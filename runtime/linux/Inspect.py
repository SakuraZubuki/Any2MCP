"""Identify an installed Linux desktop program without launching its Exec line."""

import hashlib
import json
import os
import re
import stat
import sys
import unicodedata


def desktop_entry(text, path, block=False):
    # Ignore translations and secondary actions. Never substitute field codes.
    fields = {}
    primary = found = False
    for raw in text.split("\n"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("["):
            primary = line == "[Desktop Entry]"
            if primary and found:
                return
            found |= primary
            continue
        if primary:
            key, sep, value = line.partition("=")
            key = key.strip()
            if not sep or not key or key in fields:
                return
            fields[key] = value.strip()
    name = fields.get("Name", "")
    command = fields.get("Exec", "").split()
    # Recognize a title placeholder as metadata only. The session always
    # launches the selected program directly, without any of these tokens.
    if block:
        if command[1:] != ["-b", "%U"]:
            return
        command = command[:1]
    elif command[1:] == ["--qwindowtitle", "%c"]:
        command = command[:1]
    if (0 < len(name.encode("utf-16-le")) <= 480 and "\0" not in text
            and not any(unicodedata.category(c) in ("Cc", "Cf") for c in name)
            and fields.get("Type") == "Application" and "Path" not in fields
            and all(fields.get(k, "false") == "false" for k in ["Terminal", "Hidden"])
            and command and command[0] in (path, os.path.basename(path))
            and (len(command) == 1 or len(command) == 2 and re.fullmatch("%[fFuU]", command[1]))):
        return name


def snapshot(path, executable=False):
    if os.path.realpath(path) != path:
        raise ValueError()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(fd)
        limit = 160 * 1024 * 1024 if executable else 256 * 1024
        if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_mode & 0o6022
                or not 0 < info.st_size <= limit or (executable and not info.st_mode & 1)):
            raise ValueError()
        data = handle.read(info.st_size + 1)
        if len(data) != info.st_size or os.fstat(fd).st_ctime_ns != info.st_ctime_ns:
            raise ValueError()
        return data


def elf(data):
    return len(data) >= 52 and data.startswith(b"\x7fELF")


def executable_info(path, draft):
    data = snapshot(path, True)
    result = {"executableDigest": hashlib.sha256(data).hexdigest()}
    if not elf(data):
        if not draft or not re.fullmatch(rb"#![ \t]*/usr/bin/python3", data[:256].partition(b"\n")[0]):
            raise ValueError()
        python = os.path.realpath("/usr/bin/python3")
        if not re.fullmatch(r"/usr/bin/python3\.\d{1,2}", python):
            raise ValueError()
        binary = snapshot(python, True)
        if not elf(binary):
            raise ValueError()
        result["launch"] = {"python": python, "digest": hashlib.sha256(binary).hexdigest()}
    return result


def inspect(path, draft=False):
    if not re.fullmatch("/usr/bin/[A-Za-z0-9][A-Za-z0-9+._-]{0,119}", path):
        return {"error": "EXECUTABLE"}
    try:
        info = executable_info(path, draft)
    except (OSError, ValueError):
        return {"error": "EXECUTABLE"}
    directory = "/usr/share/applications"
    entries = sorted(item for item in os.listdir(directory)
                     if re.fullmatch(r"[\w.+-]{1,180}\.desktop", item, re.ASCII))
    if len(entries) > 2048:
        return {"error": "LIMIT"}
    for filename in entries:
        launcher = os.path.join(directory, filename)
        try:
            data = snapshot(launcher)
            text = data.decode("utf-8")
            name = desktop_entry(text, path)
            if not name and draft and "launch" not in info:
                name = desktop_entry(text, path, block=True)
                if name:
                    info["launch"] = "-b"
        except (OSError, ValueError):
            continue
        if name:
            return {"name": name, "launcher": launcher,
                    "launcherDigest": hashlib.sha256(data).hexdigest(),
                    **info}
    return {"error": "REGISTRATION"}


if __name__ == "__main__":
    print(json.dumps(inspect(sys.argv[1], sys.argv[2:] == ["--draft-file"]), ensure_ascii=True))
