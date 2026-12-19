#!/usr/bin/env python3
"""Build a local Codex marketplace with a private CLI and a single-file MCP App."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parents[1]
PLUGIN = Path("plugins/issue-finder")
CATALOG = Path(".agents/plugins/marketplace.json")


def run(*argv, cwd=ROOT):
    subprocess.run(argv, cwd=cwd, check=True)


def compile_app(debug):
    app = SOURCE / "app"
    run("npm", "ci", "--no-fund", "--no-audit", cwd=app)
    run("npm", "run", "build", cwd=app)
    flags = [] if debug else ["--release"]
    run("cargo", "build", "--locked", "--bin", "issue-finder", *flags)
    metadata = subprocess.check_output(
        ["cargo", "metadata", "--no-deps", "--format-version=1"], cwd=ROOT
    )
    target = Path(json.loads(metadata)["target_directory"])
    binary = target / ("debug" if debug else "release") / "issue-finder"
    return binary, app / "dist/index.html"


def build(destination, debug=False, state_dir=None, archive=None):
    dest = destination.expanduser().resolve()
    if (dest / PLUGIN).resolve() == SOURCE:
        raise ValueError("Choose an output directory outside the plugin source")
    if archive and state_dir:
        raise ValueError("Portable archives cannot pin a local state path")
    binary, html = compile_app(debug)
    manifest = json.loads((SOURCE / "mcp.json").read_text())
    if state_dir:
        server = manifest["mcpServers"]["issue_finder_panel"]
        server["env"] = {"ISSUE_FINDER_HOME": str(state_dir.expanduser().resolve())}

    dest.mkdir(parents=True, exist_ok=True)
    # Copy an allowlist so neither .env, local history, nor an existing
    # installation's extra files can end up in a portable archive.
    files = {
        PLUGIN / "bin/issue-finder": binary,
        PLUGIN / "bin/panel.html": html,
        PLUGIN / "assets/logo.svg": SOURCE / "assets/logo.svg",
        PLUGIN / "skills/issue-panel/SKILL.md": SOURCE / "skills/issue-panel/SKILL.md",
        PLUGIN / "plugin.json": SOURCE / "plugin.json",
        Path("register.sh"): SOURCE / "register.sh",
        Path("LICENSE"): ROOT / "LICENSE",
        Path("README.md"): SOURCE / "README.md",
        Path("VALIDATION.md"): SOURCE / "VALIDATION.md",
        CATALOG: SOURCE / "marketplace.json",
    }
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        stage = Path(tmp)
        for rel, src in files.items():
            (stage / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, stage / rel)
        config = PLUGIN / "mcp.json"
        (stage / config).write_text(json.dumps(manifest, indent=2) + "\n")
        contents = [config, *files]
        if archive:
            archive = archive.expanduser().resolve()
            archive.parent.mkdir(parents=True, exist_ok=True)
            with ZipFile(stage / "marketplace.zip", "w", ZIP_DEFLATED) as bundle:
                for rel in contents:
                    bundle.write(stage / rel, Path("issue-finder-local") / rel)
            shutil.move(str(stage / "marketplace.zip"), archive)
        for rel in contents:
            if not (dest / rel).parent.resolve().is_relative_to(dest):
                raise ValueError(f"Build destination contains a symlink outside {dest}")
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            os.replace(stage / rel, dest / rel)
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dest", type=Path, default=ROOT / "dist/issue-finder-local")
    parser.add_argument("--debug", action="store_true")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--state-dir", type=Path, help="Pin an isolated ISSUE_FINDER_HOME")
    options.add_argument("--archive", type=Path, help="Also write a portable zip for this OS and CPU")
    args = parser.parse_args()
    print(build(args.dest, args.debug, args.state_dir, args.archive))
