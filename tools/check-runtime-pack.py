#!/usr/bin/env python3
"""Sanity-check a Pi Desktop runtime pack before it is published.

The pack is the `assets/usr.zip` embedded in every release APK. It is built
outside this repository (Termux packages, RPATH-relocated for the app's private
prefix) and is too large to keep in Git, so this script is the guard rail that
runs before uploading a release:

    python3 tools/check-runtime-pack.py PiDesktop-1.1.5.apk

It accepts either an APK (the zip is read from `assets/usr.zip`) or a bare
`usr.zip`, and verifies that the executables the agent relies on are present,
that entry names cannot escape the extraction directory, and that the archive
is not accidentally empty.

`bin/fermix` (Fermix Stage-1 compiler, see tools/build-fermix-android.mjs) is
optional while the runtime repack cadence catches up: if present it must be a
little-endian ELF64 aarch64 executable; pass --require-fermix once the pack
always ships it.

Exit code 0 means the pack passed; 1 means do not publish it.
"""

import argparse
import hashlib
import io
import os
import struct
import sys
import zipfile

REQUIRED_BINS = [
    "node",
    "npm",
    "npx",
    "pi",
    "bash",
    "git",
    "curl",
    "jq",
    "rg",
    "fd",
    "ffmpeg",
    "ffprobe",
    "python3",
    "pip",
]

# Optional binaries: validated when present, required only with --require-fermix.
OPTIONAL_BINS = [
    "fermix",
]

MIN_LIBRARIES = 20


def is_arm64_elf(data):
    """True for a little-endian ELF64 with e_machine == EM_AARCH64 (183)."""
    if len(data) < 20 or data[:4] != b"\x7fELF":
        return False
    if data[4] != 2 or data[5] != 1:
        return False
    return struct.unpack_from("<H", data, 18)[0] == 183


class TarXzPack:
    """usr.tar.xz 的 ZipFile 同形适配器。

    tarfile 的流模式只能顺序读一次、不能回读，所以构造时顺序扫一遍：
    只把每个成员的前 4 KB 留下（校验 ELF / RPATH / 脚本 shebang 都够用），
    整个过程不把 370 MB 解到内存里。
    """

    CHUNK = 4096
    FULL = 1024 * 1024

    def __init__(self, src):
        import tarfile
        own = None
        if isinstance(src, (str, bytes)):
            own = open(src, "rb")
            src = own
        self._files = {}
        try:
            tar = tarfile.open(fileobj=src, mode="r|xz")
            for info in tar:
                if not (info.isfile() or info.issym()):
                    continue
                name = info.name.lstrip("./")
                if name.startswith("usr/"):
                    name = name[4:]
                f = tar.extractfile(info)
                if not f:
                    self._files[name] = b""
                    continue
                # 小文件（脚本、配置）读完整内容，供整文件比对；
                # 大文件（ELF / 二进制）只留头部，校验 ELF / RPATH 足够。
                self._files[name] = f.read() if info.size <= self.FULL else f.read(self.CHUNK)
                f.close()
            tar.close()
        finally:
            if own:
                own.close()

    def namelist(self):
        return list(self._files.keys())

    def read(self, name):
        if name not in self._files:
            raise KeyError(name)
        return self._files[name]

    def close(self):
        self._files.clear()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


class _ApkMemberReader(io.RawIOBase):
    """把 APK 里某个条目当作文件流交给 tarfile，不整体读进内存。"""

    def __init__(self, zf, name):
        self._stream = zf.open(name)

    def readable(self):
        return True

    def readinto(self, b):
        data = self._stream.read(len(b))
        if not data:
            return 0
        b[: len(data)] = data
        return len(data)

    def close(self):
        self._stream.close()
        super().close()


def open_pack(archive):
    """Return (pack, outer_apk) for a bare usr.tar.xz / usr.zip or an APK containing one."""
    if archive.endswith(".xz"):
        return TarXzPack(archive), None
    if archive.endswith(".zip"):
        return zipfile.ZipFile(archive), None
    outer = zipfile.ZipFile(archive)
    names = outer.namelist()
    if "assets/usr.tar.xz" in names:
        return TarXzPack(_ApkMemberReader(outer, "assets/usr.tar.xz")), outer
    if "assets/usr.zip" in names:
        return zipfile.ZipFile(io.BytesIO(outer.read("assets/usr.zip"))), outer
    return outer, None


def check(pack, require_fermix=False):
    problems = []
    names = pack.namelist()
    if not names:
        return ["运行时包是空的"]

    present = set(names)
    for binary in REQUIRED_BINS:
        if "bin/" + binary not in present:
            problems.append("缺少可执行文件: bin/" + binary)

    # Fermix Stage-1 compiler: optional while the pack cadence catches up.
    for binary in OPTIONAL_BINS:
        rel = "bin/" + binary
        if rel in present:
            try:
                data = pack.read(rel)
            except Exception as exc:
                problems.append("读不了 %s: %s" % (rel, exc))
                continue
            if not is_arm64_elf(data):
                problems.append("%s 不是 arm64-v8a ELF 可执行文件" % rel)
        elif binary == "fermix" and require_fermix:
            problems.append("缺少可执行文件: " + rel + "（--require-fermix）")

    for name in names:
        parts = name.split("/")
        if name.startswith("/") or ".." in parts:
            problems.append("不安全的压缩包路径: " + name)

    libraries = [n for n in names if n.startswith("lib/") and n.endswith(".so")]
    if len(libraries) < MIN_LIBRARIES:
        problems.append(
            "lib/ 下的共享库只有 %d 个（至少应有 %d 个），运行时可能不完整"
            % (len(libraries), MIN_LIBRARIES)
        )

    # The approval extension exists twice: repo source and the copy Pi loads
    # from usr/share/pi. They must be byte-identical.
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    repo_ext = os.path.join(root, "permission-extension.js")
    if "share/pi/pi-permission.js" in present and os.path.isfile(repo_ext):
        with open(repo_ext, "rb") as fh:
            repo_sha = hashlib.sha256(fh.read()).hexdigest()
        pack_sha = hashlib.sha256(pack.read("share/pi/pi-permission.js")).hexdigest()
        if repo_sha != pack_sha:
            problems.append(
                "permission-extension.js 与运行时 share/pi/pi-permission.js 不一致"
            )

    return problems


def elf_dynamic_strings(data):
    """Return DT_RPATH / DT_RUNPATH strings from a little-endian ELF64 binary."""
    if len(data) < 64 or data[:4] != b"\x7fELF" or data[4] != 2:
        return []
    endian = "<" if data[5] == 1 else ">"
    try:
        phoff = struct.unpack_from(endian + "Q", data, 32)[0]
        phentsize = struct.unpack_from(endian + "H", data, 54)[0]
        phnum = struct.unpack_from(endian + "H", data, 56)[0]
        loads = []
        dynamic = None
        for i in range(phnum):
            off = phoff + i * phentsize
            p_type = struct.unpack_from(endian + "I", data, off)[0]
            p_offset = struct.unpack_from(endian + "Q", data, off + 8)[0]
            p_vaddr = struct.unpack_from(endian + "Q", data, off + 16)[0]
            p_filesz = struct.unpack_from(endian + "Q", data, off + 32)[0]
            if p_type == 1:
                loads.append((p_vaddr, p_offset, p_filesz))
            elif p_type == 2:
                dynamic = (p_offset, p_filesz)
        if not dynamic:
            return []
        tags = {}
        off, size = dynamic
        for j in range(0, size, 16):
            tag, val = struct.unpack_from(endian + "QQ", data, off + j)
            if tag == 0:
                break
            tags[tag] = val
        strtab = tags.get(5)
        if strtab is None:
            return []

        def vaddr_to_off(v):
            for va, fo, fs in loads:
                if va <= v < va + fs:
                    return fo + (v - va)
            return None

        base = vaddr_to_off(strtab)
        if base is None:
            return []
        out = []
        for tag in (15, 29):  # DT_RPATH, DT_RUNPATH
            val = tags.get(tag)
            if val is None:
                continue
            # Note: the value is an offset into DT_STRTAB, not a vaddr.
            pos = base + val
            if pos < 0 or pos >= len(data):
                continue
            stop = data.find(b"\0", pos)
            out.append(data[pos:stop].decode("utf-8", "replace"))
        return out
    except (struct.error, IndexError):
        return []


def check_elf_rpaths(pack):
    """--deep: RPATH/RUNPATH must be relocatable, not the build host prefix."""
    problems = []
    for name in pack.namelist():
        if not name.startswith("bin/"):
            continue
        try:
            data = pack.read(name)
        except Exception:
            continue
        if not data.startswith(b"\x7fELF"):
            continue
        for rpath in elf_dynamic_strings(data):
            if "/data/data/cc.codroid" in rpath or "/data/user/0/" in rpath:
                problems.append("RPATH 仍指向旧绝对路径: %s (%s)" % (name, rpath))
            elif "$ORIGIN" not in rpath:
                problems.append("RPATH 不是可重定位的 $ORIGIN: %s (%s)" % (name, rpath))
    return problems



def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "archive",
        nargs="?",
        default="pi-app/src/main/assets/usr.tar.xz",
        help="APK、usr.tar.xz 或 usr.zip（默认：pi-app/src/main/assets/usr.tar.xz）",
    )
    parser.add_argument(
        "--deep",
        action="store_true",
        help="逐条解压校验 CRC（较慢，发布前建议开启）",
    )
    parser.add_argument(
        "--require-fermix",
        action="store_true",
        help="要求运行时包必须包含 bin/fermix（arm64-v8a ELF）",
    )
    args = parser.parse_args(argv)

    try:
        pack, apk = open_pack(args.archive)
    except (OSError, zipfile.BadZipFile, EOFError) as exc:
        print("无法读取 %s: %s" % (args.archive, exc), file=sys.stderr)
        return 1

    with pack:
        problems = check(pack, require_fermix=args.require_fermix)
        names = pack.namelist()
        if args.deep:
            bad = pack.testzip()
            if bad:
                problems.append("CRC 校验失败: " + bad)
            problems.extend(check_elf_rpaths(pack))
    total = len(names)
    libraries = [n for n in names if n.startswith("lib/") and n.endswith(".so")]

    if problems:
        print("运行时包检查失败：", file=sys.stderr)
        for problem in problems:
            print("  - " + problem, file=sys.stderr)
        return 1

    print(
        "运行时包 OK：%d 个条目，%d 个必需可执行文件，%d 个共享库（%s）"
        % (
            total,
            len(REQUIRED_BINS),
            len(libraries),
            "APK 内嵌" if apk else "独立 zip",
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())