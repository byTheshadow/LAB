/**
 * 单进程测试入口。
 *
 * 本沙箱里 `node --test` 会 spawn 子进程而被拒（EPERM），所以直接按顺序 import
 * 所有测试文件，让 node:test 在主进程里跑。失败时进程退出码非 0。
 */

import './msgpack.test.mjs';
import './endpoints.test.mjs';
import './payload.test.mjs';
import './stream.test.mjs';
import './queue.test.mjs';
import './artist-parse.test.mjs';
import './artist-random.test.mjs';
import './wardrobe-random.test.mjs';
import './result-clone.test.mjs';
import './png-clean.test.mjs';
import './batch-rerun.test.mjs';
import './effort.test.mjs';
import './help.test.mjs';
import './help-tip.test.mjs';
import './param-freedom.test.mjs';
import './multi-sample.test.mjs';
import './model-mode.test.mjs';
import './png-meta.test.mjs';
import './png-alpha.test.mjs';
import './png-deep-clean.test.mjs';
import './zip.test.mjs';
import './cfg-rescale.test.mjs';
import './prompt-highlight.test.mjs';
import './billing.test.mjs';
import './disclaimer.test.mjs';
import './integration.test.mjs';
import './acceptance-errors.test.mjs';
import './viewer-follow.test.mjs';
import './prompt-prefix.test.mjs';
import './group-copy.test.mjs';
import './png-import.test.mjs';
import './library-transfer.test.mjs';
import './prompt-editor.test.mjs';
import './results-filter.test.mjs';
import './results-compare.test.mjs';
import './zip-read.test.mjs';
import './upscale.test.mjs';
import './img2img.test.mjs';
import './inpaint.test.mjs';
import './precise-reference.test.mjs';
import './vibe.test.mjs';
