"""
Builds a vbaProject.bin (an [MS-CFB] compound file holding an [MS-OVBA] VBA project) from module source text, so test
workbooks can carry real macros without Excel. Used only to build fixtures; the macros are never run by anything.

Checked against an independent reader (oletools' olevba) when the fixtures are built: see build_portfolio.py.
"""
import struct


# ---- [MS-OVBA] 2.4.1 compression ------------------------------------------------------------------------------------
def _compress_chunk(data: bytes) -> bytes:
    out = bytearray()
    pos = 0
    while pos < len(data):
        flag_at = len(out)
        out.append(0)
        flags = 0
        for bit in range(8):
            if pos >= len(data):
                break
            # bit count for this position in the decompressed chunk ([MS-OVBA] 2.4.1.3.19.1)
            diff = pos
            bit_count = 4
            while (1 << bit_count) < diff:
                bit_count += 1
            bit_count = max(bit_count, 4)
            length_mask = 0xFFFF >> bit_count
            max_len = length_mask + 3
            best_len, best_off = 0, 0
            for cand in range(pos - 1, -1, -1):
                n = 0
                while n < max_len and pos + n < len(data) and data[cand + n] == data[pos + n]:
                    n += 1
                if n > best_len:
                    best_len, best_off = n, pos - cand
                    if n == max_len:
                        break
            if best_len >= 3:
                token = ((best_off - 1) << (16 - bit_count)) | (best_len - 3)
                out += struct.pack("<H", token)
                flags |= 1 << bit
                pos += best_len
            else:
                out.append(data[pos])
                pos += 1
        out[flag_at] = flags
    return bytes(out)


def compress(data: bytes) -> bytes:
    out = bytearray(b"\x01")
    for i in range(0, max(len(data), 1), 4096):
        chunk = data[i:i + 4096]
        body = _compress_chunk(chunk)
        if len(body) <= 4096:
            out += struct.pack("<H", 0x8000 | 0x3000 | (len(body) + 2 - 3)) + body
        else:  # incompressible: a raw chunk of exactly 4096 bytes
            assert len(chunk) == 4096
            out += struct.pack("<H", 0x3000 | (4096 + 2 - 3)) + chunk
    return bytes(out)


# ---- the dir stream ([MS-OVBA] 2.3.4.2) -----------------------------------------------------------------------------
def _rec(rid: int, data: bytes) -> bytes:
    return struct.pack("<HI", rid, len(data)) + data


def _dir_stream(modules) -> bytes:
    cp = 1252
    enc = lambda s: s.encode("cp1252")
    u16 = lambda s: s.encode("utf-16-le")
    d = bytearray()
    d += _rec(0x0001, struct.pack("<I", 1))           # SYSKIND win32
    d += _rec(0x0002, struct.pack("<I", 0x409))       # LCID
    d += _rec(0x0014, struct.pack("<I", 0x409))       # LCIDINVOKE
    d += _rec(0x0003, struct.pack("<H", cp))          # CODEPAGE
    d += _rec(0x0004, enc("VBAProject"))              # NAME
    d += _rec(0x0005, b"") + _rec(0x0040, b"")        # DOCSTRING (+ unicode)
    d += _rec(0x0006, b"") + _rec(0x003D, b"")        # HELPFILEPATH (+ second)
    d += _rec(0x0007, struct.pack("<I", 0))           # HELPCONTEXT
    d += _rec(0x0008, struct.pack("<I", 0))           # LIBFLAGS
    d += struct.pack("<HI", 0x0009, 4) + struct.pack("<IH", 1, 0)  # VERSION: Reserved=4, then major (4) and minor (2)
    d += _rec(0x000C, b"") + _rec(0x003C, b"")        # CONSTANTS (+ unicode)
    d += _rec(0x000F, struct.pack("<H", len(modules)))  # MODULES count
    d += _rec(0x0013, struct.pack("<H", 0xFFFF))      # PROJECTCOOKIE
    for name, kind, _ in modules:
        d += _rec(0x0019, enc(name)) + _rec(0x0047, u16(name))
        d += _rec(0x001A, enc(name)) + _rec(0x0032, u16(name))
        d += _rec(0x001C, b"") + _rec(0x0048, b"")
        d += _rec(0x0031, struct.pack("<I", 0))       # source starts at offset 0 (no performance cache)
        d += _rec(0x001E, struct.pack("<I", 0))
        d += _rec(0x002C, struct.pack("<H", 0xFFFF))
        d += _rec(0x0021 if kind == "procedural" else 0x0022, b"")
        d += _rec(0x002B, b"")                        # module terminator
    d += _rec(0x0010, b"")                            # dir terminator
    return bytes(d)


# ---- [MS-CFB] version 3 writer ----------------------------------------------------------------------------------------
SS, MS, CUTOFF = 512, 64, 4096
END, FREE, FATSECT = 0xFFFFFFFE, 0xFFFFFFFF, 0xFFFFFFFD


def _cfb(tree) -> bytes:
    """tree: {"PROJECT": bytes, "VBA": {"dir": bytes, ...}} → compound file bytes."""
    entries = [{"name": "Root Entry", "type": 5, "children": []}]

    def add(parent_idx, node):
        for name, val in node.items():
            idx = len(entries)
            if isinstance(val, dict):
                entries.append({"name": name, "type": 1, "children": []})
                entries[parent_idx]["children"].append(idx)
                add(idx, val)
            else:
                entries.append({"name": name, "type": 2, "data": val})
                entries[parent_idx]["children"].append(idx)
    add(0, tree)

    # Sibling trees: a chain sorted by (length, upper-case name), each linked to the next through its right sibling.
    for e in entries:
        e.setdefault("left", FREE); e.setdefault("right", FREE); e.setdefault("child", FREE)
    for e in entries:
        kids = sorted(e.get("children", []), key=lambda i: (len(entries[i]["name"]), entries[i]["name"].upper()))
        if kids:
            e["child"] = kids[0]
            for a, b in zip(kids, kids[1:]):
                entries[a]["right"] = b

    mini = bytearray()
    minifat = []
    big = []
    for e in entries:
        if e["type"] != 2:
            continue
        data = e["data"]
        e["size"] = len(data)
        if len(data) < CUTOFF:
            start = len(mini) // MS
            n = max(1, -(-len(data) // MS))
            e["start"] = start if data else END
            if data:
                minifat += [start + k + 1 for k in range(n - 1)] + [END]
                mini += data + b"\0" * (n * MS - len(data))
        else:
            big.append(e)

    def sectors(nbytes):
        return -(-nbytes // SS)

    dir_bytes_len = len(entries) * 128
    n_dir = sectors(dir_bytes_len)
    n_minifat = sectors(len(minifat) * 4)
    n_mini = sectors(len(mini))
    n_big = [sectors(e["size"]) for e in big]
    n_data = n_dir + n_minifat + n_mini + sum(n_big)
    n_fat = 1
    while n_fat * (SS // 4) < n_data + n_fat:
        n_fat += 1
    assert n_fat <= 109
    fat = [FATSECT] * n_fat
    def alloc(n):
        start = len(fat)
        for k in range(n):
            fat.append(start + k + 1 if k < n - 1 else END)
        return start if n else END
    dir_start = alloc(n_dir)
    minifat_start = alloc(n_minifat)
    mini_start = alloc(n_mini)
    for e, n in zip(big, n_big):
        e["start"] = alloc(n)
    fat += [FREE] * (n_fat * (SS // 4) - len(fat))
    entries[0]["start"] = mini_start if mini else END
    entries[0]["size"] = len(mini)

    def dirent(e):
        name = e["name"].encode("utf-16-le") + b"\0\0"
        b = name + b"\0" * (64 - len(name))
        b += struct.pack("<HBB", len(name), e["type"], 1)  # name length, type, colour black
        b += struct.pack("<III", e["left"], e["right"], e["child"])
        b += b"\0" * 16 + struct.pack("<I", 0) + b"\0" * 16  # CLSID, state bits, times
        b += struct.pack("<IQ", e.get("start", 0) if e["type"] != 1 else 0, e.get("size", 0))
        return b
    dirdata = b"".join(dirent(e) for e in entries)
    dirdata += (b"\0" * 64 + struct.pack("<HBB", 0, 0, 0) + struct.pack("<III", FREE, FREE, FREE) + b"\0" * 48) * ((n_dir * SS - len(dirdata)) // 128)

    header = bytearray(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1" + b"\0" * 16)
    header += struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6) + b"\0" * 6
    header += struct.pack("<IIII", 0, n_fat, dir_start, 0)
    header += struct.pack("<IIIII", CUTOFF, minifat_start if minifat else END, n_minifat, END, 0)
    difat = list(range(n_fat)) + [FREE] * (109 - n_fat)
    header += struct.pack("<109I", *difat)
    assert len(header) == 512

    body = bytearray()
    body += struct.pack(f"<{len(fat)}I", *fat)
    body += dirdata
    mf = minifat + [FREE] * (n_minifat * (SS // 4) - len(minifat))
    body += struct.pack(f"<{len(mf)}I", *mf) if mf else b""
    body += bytes(mini) + b"\0" * (n_mini * SS - len(mini))
    for e, n in zip(big, n_big):
        body += e["data"] + b"\0" * (n * SS - e["size"])
    return bytes(header + body)


def build(modules) -> bytes:
    """modules: [(name, "procedural"|"document", source)] → vbaProject.bin bytes."""
    vba = {"dir": compress(_dir_stream(modules)), "_VBA_PROJECT": bytes([0xCC, 0x61, 0xFF, 0xFF, 0x00, 0x00, 0x00])}
    project = ['ID="{00000000-0000-0000-0000-000000000000}"']
    for name, kind, src in modules:
        if kind == "document":
            head = f'Attribute VB_Name = "{name}"\r\nAttribute VB_Base = "0{{00020819-0000-0000-C000-000000000046}}"\r\nAttribute VB_GlobalNameSpace = False\r\nAttribute VB_Creatable = False\r\nAttribute VB_PredeclaredId = True\r\nAttribute VB_Exposed = True\r\n'
            project.append(f"Document={name}/&H00000000")
        else:
            head = f'Attribute VB_Name = "{name}"\r\n'
            project.append(f"Module={name}")
        text = head + src.replace("\r\n", "\n").replace("\n", "\r\n")
        vba[name] = compress(text.encode("cp1252"))
    project += ['Name="VBAProject"', 'HelpContextID="0"', 'VersionCompatible32="393222000"', "", "[Host Extender Info]", "&H00000001={3832D640-CF90-11CF-8E43-00A0C911005A};VBE;&H00000000", ""]
    return _cfb({"PROJECT": "\r\n".join(project).encode("cp1252"), "VBA": vba})
