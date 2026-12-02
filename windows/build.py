"""Build a self-contained Windows desktop ZIP on Windows, macOS or Linux."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.request
import zipfile

WINDOWS = Path(__file__).resolve().parent
ROOT = WINDOWS.parent
ELECTRON = "45.6.0"
RUNTIMES = {
    "x64": ("db3d574a51ccedc5b113002b364a9f5d89def2764dc42f9c3bbcf4fb49759ce9", 0x8664),
    "arm64": ("288806c8f5c58faa94ae76c2df8f607972d3a5125e25a929b0b8f9a6d9c1e04e", 0xaa64),
}


def digest(file):
    with file.open("rb") as stream:
        checksum = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
        return checksum.hexdigest()


def runtime_zip(arch, override):
    name = f"electron-v{ELECTRON}-win32-{arch}.zip"
    archive = override or ROOT / "build" / "windows-cache" / name
    expected, _ = RUNTIMES[arch]
    if not override and (not archive.exists() or digest(archive) != expected):
        archive.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=archive.parent, delete=False) as scratch:
            download = Path(scratch.name)
        try:
            url = f"https://github.com/electron/electron/releases/download/v{ELECTRON}/{name}"
            with urllib.request.urlopen(url, timeout=90) as response, download.open("wb") as target:
                shutil.copyfileobj(response, target)
            if digest(download) != expected:
                raise ValueError(f"{name} 校验失败")
            os.replace(download, archive)
        finally:
            download.unlink(missing_ok=True)
    if digest(archive) != expected:
        raise ValueError(f"{name} SHA256 与官方发行清单不一致")
    return archive


def build(arch, archive):
    manifest = json.loads((WINDOWS / "package.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    subprocess.run(["node", str(ROOT / "importer/build.mjs")], check=True)
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    name = f"PromptDesk-{version}-Windows-{arch}-PREVIEW.zip"
    with tempfile.TemporaryDirectory(dir=dist) as temp:
        stage = Path(temp) / "PromptDesk"
        with zipfile.ZipFile(archive) as source:
            source.extractall(stage)
        exe = stage / "PromptDesk.exe"
        subprocess.run(["node", str(WINDOWS / "build-tools/brand.mjs"), str(stage / "electron.exe"),
                        str(exe), str(ROOT / "Assets/AppIcon.ico"), version], check=True)
        (stage / "electron.exe").unlink()
        with exe.open("rb") as stream:
            stream.seek(0x3c)
            stream.seek(struct.unpack("<I", stream.read(4))[0])
            if stream.read(6) != b"PE\0\0" + struct.pack("<H", RUNTIMES[arch][1]):
                raise ValueError("EXE 目标架构错误")
        # Electron's default sample takes precedence only if the real app is missing.
        (stage / "resources/default_app.asar").unlink(missing_ok=True)
        app = stage / "resources/app"
        (app / "windows/ui").mkdir(parents=True)
        (app / "Assets").mkdir()
        manifest["main"] = "windows/main.cjs"
        (app / "package.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        for file in ("main.cjs", "preload.cjs", "skills.cjs", "store.cjs", "usage-scan-win.py", "document-import.cjs"):
            shutil.copyfile(WINDOWS / file, app / "windows" / file)
        for file in ("index.html", "app.js", "style.css"):
            shutil.copyfile(WINDOWS / "ui" / file, app / "windows/ui" / file)
        for file in ("AppIcon.png", "usage-scan.py"):
            shutil.copyfile(ROOT / "Assets" / file, app / "Assets" / file)
        shutil.copyfile(ROOT / "build/word-reader.cjs", app / "Assets/word-reader.cjs")
        shutil.copyfile(ROOT / "build/legacy-word-reader.cjs", app / "Assets/legacy-word-reader.cjs")
        shutil.copyfile(ROOT / "build/word-reader-licenses.txt", stage / "LICENSE-WordReader.txt")
        shutil.copyfile(ROOT / "LICENSE", stage / "LICENSE-PromptDesk.txt")
        shutil.copyfile(WINDOWS / "使用说明.txt", stage / "使用说明.txt")
        shutil.copytree(ROOT / "Examples/meeting-brief", stage / "Examples/meeting-brief")
        temporary_zip = Path(temp) / name
        with zipfile.ZipFile(temporary_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as target:
            for file in sorted(stage.rglob("*")):
                if file.is_file():
                    target.write(file, file.relative_to(stage.parent))
        with zipfile.ZipFile(temporary_zip) as final:
            damaged = final.testzip()
            if damaged:
                raise ValueError(f"ZIP 校验失败: {damaged}")
        checksum = digest(temporary_zip)
        os.replace(temporary_zip, dist / name)
        (dist / (name + ".sha256")).write_text(f"{checksum}  {name}\n", encoding="utf-8")
        print(dist / name, checksum, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=RUNTIMES, default="x64")
    parser.add_argument("--runtime", type=Path, help="Pre-downloaded official runtime archive")
    args = parser.parse_args()
    build(args.arch, runtime_zip(args.arch, args.runtime))
