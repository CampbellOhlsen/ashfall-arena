// Graphics quality detection. Weak / integrated GPUs use the "low" tier:
// direct rendering, one shadow cascade, pooled torch lights and lighter effects.
// Force a tier with ?q=low or ?q=high.

const WEAK_GPU =
  /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic|intel(?!.*\barc\b)|uhd graphics|hd graphics|iris|mali-|adreno|powervr|videocore/i;

export function detectQuality(renderer) {
  let rendererName = 'unknown';
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) rendererName = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'unknown');
  } catch {
    // Ignore: keep the safe default.
  }

  let override = '';
  try {
    override = (new URLSearchParams(window.location.search).get('q') || '').toLowerCase();
  } catch {
    override = '';
  }

  const cores = navigator.hardwareConcurrency || 8;
  const memory = navigator.deviceMemory || 8;
  const weakGpu = WEAK_GPU.test(rendererName);
  const low = override === 'low' ? true : override === 'high' ? false : weakGpu || cores <= 2 || memory <= 2;

  return {
    tier: low ? 'low' : 'high',
    low,
    renderer: rendererName,
    weakGpu,
  };
}
