# kugou-kgm-decoder

- Upstream: https://github.com/ghtz08/kugou-kgm-decoder
- Integrated release: **v0.1.2**
- Upstream license: **Anti 996 License Version 1.0 (Draft)**; see `LICENSE`.
- Release downloads: https://github.com/ghtz08/kugou-kgm-decoder/releases/tag/v0.1.2

`scripts/install-kgm-decoder.ts` downloads the official Windows x64 or Linux x64 binary into the project's `tools` directory and verifies its pinned SHA256 digest before installation. No upstream binary is checked into this directory.

The backend invokes the decoder as `kgm-decoder <input> --keep-file`. Uploaded or scanned KGM files are first copied into `data/originals`; source files from scanned folders are never modified. Decoded audio is moved into `data/music`.

Only process files that you own or are otherwise authorized to use. This integration does not grant rights to copyrighted content and must not be used to bypass rights or permissions you do not hold.
