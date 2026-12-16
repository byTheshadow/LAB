/**
 * 独立放大（upscale）的协议常量。
 *
 * 证据（2026-12-15，当前官方 bundle 与文档；详见 `验收/放大-核对.md`）：
 * - POST /ai/upscale，multipart image 分片 + request JSON（引用 image，并带 model / declared_blur_sigma）；
 * - model = nai-diffusion-5-curated，declared_blur_sigma = 0；
 * - 固定 4×，没有 scale / width / height 参数；响应是 ZIP（image*.png）。
 */
export const UPSCALE = {
  factor: 4,
  model: 'nai-diffusion-5-curated',
  declaredBlurSigma: 0,
};
