# Vendored files

Loaded by the page as is, with no build step. Update by downloading the new version from the
same place, checking it against the npm tarball, and replacing the version and hashes below.

| File | Package | Version | Source | SHA-256 |
| --- | --- | --- | --- | --- |
| `hls.light.min.js` | [hls.js](https://github.com/video-dev/hls.js) (Apache-2.0, see `LICENSE`) | 1.7.4 | https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.light.min.js | `482cccb3a224554f64d8c2cf0d335dba4a3819bdb726afbfddfe15de4c277d82` |
| `LICENSE` | hls.js | 1.7.4 | https://cdn.jsdelivr.net/npm/hls.js@1.7.4/LICENSE | `ca8773cf798c7ed997d4dd7c8e23c348699f8d5b7462636694cc14de6cda12db` |

Both files are identical to the ones in the npm tarball `hls.js-1.7.4.tgz`, whose integrity is
`sha512-3GlxGdPvT2YHvQYOt+yOzT/DEior/qJVNIylHA77kgeoBTdQQqi70GwefNEUmHQeNGyjC8U62+bruqW/Tpm+tg==`.

hls.js plays HLS on Android, whose web view has no native HLS; `ui/src/video.ts` loads it only
there. The light build leaves out subtitles inside the stream, alternate audio and DRM: the
subtitles come as separate `<track>` files.
