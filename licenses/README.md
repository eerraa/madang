# Windows runtime notices

Madang is distributed under the Apache License 2.0 in the root LICENSE file. Third-party components retain their original terms. The installed package includes license files alongside the packages in `node_modules`. These additional files cover the bundled runtime and packages that omit a separate license file.

| Component | License text |
| --- | --- |
| Node.js 24.18.0 and the dependencies in its executable | [Node.js distribution notices](node-v24.18.0.txt) from [Node.js](https://github.com/nodejs/node/blob/v24.18.0/LICENSE) |
| Wrangler, Miniflare and Cloudflare Workers SDK packages | [Cloudflare MIT license](cloudflare.txt) from [Workers SDK](https://github.com/cloudflare/workers-sdk/blob/main/LICENSE-MIT) |
| workerd, its Windows executable and Workers types | [Apache License 2.0](../LICENSE) from [workerd](https://github.com/cloudflare/workerd/blob/main/LICENSE) |
| Visual C++ runtime beside workerd: `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll` | Microsoft's [redistributable files](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution), unmodified and signed by Microsoft |
| esbuild Windows executable | [esbuild MIT license](https://github.com/evanw/esbuild/blob/main/LICENSE.md), also in `node_modules/esbuild/LICENSE.md` |
| tr46 | [MIT license](tr46.txt) from [tr46](https://github.com/jsdom/tr46/blob/main/LICENSE.md) |
| undici-types | [MIT license](undici-types.txt) from [Undici](https://github.com/nodejs/undici/blob/v5.26.5/LICENSE) |

The QR code generator's license is included in its JavaScript file.
