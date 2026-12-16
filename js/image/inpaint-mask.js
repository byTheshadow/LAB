import { h } from '../ui/dom.js';

/**
 * 浏览器内的局部重绘遮罩编辑器。
 * 遮罩使用「透明 = 保留，白色不透明 = 重绘」的 PNG，和官方 canvas 的 mask 语义对齐。
 */
export function createInpaintMaskEditor(imageBlob) {
  const status = h('div', { class: 'hint' }, '正在读取底图…');
  const brushOutput = h('output', {}, '80');
  const brush = h('input', {
    type: 'range',
    min: 8,
    max: 240,
    step: 1,
    value: 80,
    'aria-label': '遮罩画笔大小',
    oninput: (event) => {
      brushOutput.textContent = String(event.target.value);
    },
  });
  const paintButton = h('button', {
    class: 'btn ghost small is-on',
    type: 'button',
    'aria-pressed': 'true',
    onclick: () => setMode('paint'),
  }, '画遮罩');
  const eraseButton = h('button', {
    class: 'btn ghost small',
    type: 'button',
    'aria-pressed': 'false',
    onclick: () => setMode('erase'),
  }, '擦除');
  const clearButton = h('button', {
    class: 'btn ghost small',
    type: 'button',
    onclick: () => clearMask(),
  }, '清空');
  const invertButton = h('button', {
    class: 'btn ghost small',
    type: 'button',
    onclick: () => invertMask(),
  }, '反选');
  const imageCanvas = document.createElement('canvas');
  imageCanvas.className = 'inpaint-canvas';
  imageCanvas.setAttribute('aria-label', '局部重绘底图');
  const maskCanvas = document.createElement('canvas');
  const maskPreviewCanvas = document.createElement('canvas');
  maskPreviewCanvas.className = 'inpaint-canvas inpaint-mask-preview';
  maskPreviewCanvas.setAttribute('aria-hidden', 'true');
  const canvasWrap = h('div', { class: 'inpaint-canvas-wrap' }, imageCanvas, maskPreviewCanvas);
  const brushRow = h(
    'div',
    { class: 'inpaint-tools' },
    paintButton,
    eraseButton,
    h('label', { class: 'inpaint-brush' }, '画笔', brush, brushOutput, ' px'),
    clearButton,
    invertButton,
  );
  const body = h(
    'div',
    { class: 'stack inpaint-editor' },
    h('p', { class: 'break' }, '在图上涂蓝要重绘的区域；未涂区域会尽量保留。原图与历史记录不会被覆盖。'),
    brushRow,
    canvasWrap,
    status,
    h('div', { class: 'hint warn-text' }, '局部重绘可能消耗 Anlas；是否免费以官方扣费为准，这里不显示金额。'),
  );

  let mode = 'paint';
  let hasMask = false;
  let drawing = false;
  let lastPoint = null;
  let imageReady = false;
  let sourceUrl = null;
  let image = null;

  function setMode(next) {
    mode = next === 'erase' ? 'erase' : 'paint';
    const painting = mode === 'paint';
    paintButton.classList.toggle('is-on', painting);
    eraseButton.classList.toggle('is-on', !painting);
    paintButton.setAttribute('aria-pressed', String(painting));
    eraseButton.setAttribute('aria-pressed', String(!painting));
  }

  function redrawMaskPreview() {
    if (!imageReady) return;
    const context = maskPreviewCanvas.getContext('2d');
    context.clearRect(0, 0, maskPreviewCanvas.width, maskPreviewCanvas.height);
    context.fillStyle = 'rgba(91, 134, 255, .62)';
    context.fillRect(0, 0, maskPreviewCanvas.width, maskPreviewCanvas.height);
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(maskCanvas, 0, 0);
    context.globalCompositeOperation = 'source-over';
  }

  function clearMask() {
    if (!imageReady) return;
    maskCanvas.getContext('2d').clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    hasMask = false;
    redrawMaskPreview();
    status.textContent = '还没有遮罩；请在底图上涂出要重绘的区域。';
  }

  function invertMask() {
    if (!imageReady) return;
    const context = maskCanvas.getContext('2d');
    const pixels = context.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const alpha = pixels.data[i + 3];
      pixels.data[i] = 255;
      pixels.data[i + 1] = 255;
      pixels.data[i + 2] = 255;
      pixels.data[i + 3] = 255 - alpha;
    }
    context.putImageData(pixels, 0, 0);
    hasMask = true;
    redrawMaskPreview();
    status.textContent = '已反选遮罩；蓝色区域会被重绘。';
  }

  function pointFromEvent(event) {
    const rect = maskPreviewCanvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(maskCanvas.width, (event.clientX - rect.left) * maskCanvas.width / rect.width)),
      y: Math.max(0, Math.min(maskCanvas.height, (event.clientY - rect.top) * maskCanvas.height / rect.height)),
    };
  }

  function drawTo(point) {
    const context = maskCanvas.getContext('2d');
    context.save();
    context.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
    context.strokeStyle = '#fff';
    context.fillStyle = '#fff';
    context.lineWidth = Number(brush.value);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    if (!lastPoint) {
      context.beginPath();
      context.arc(point.x, point.y, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.beginPath();
      context.moveTo(lastPoint.x, lastPoint.y);
      context.lineTo(point.x, point.y);
      context.stroke();
    }
    context.restore();
    lastPoint = point;
    hasMask = true;
    redrawMaskPreview();
  }

  maskPreviewCanvas.addEventListener('pointerdown', (event) => {
    if (!imageReady) return;
    drawing = true;
    lastPoint = null;
    try {
      maskPreviewCanvas.setPointerCapture?.(event.pointerId);
    } catch {
      // 合成事件或触摸实现可能没有可捕获的 active pointer；绘制本身仍可继续。
    }
    drawTo(pointFromEvent(event));
    status.textContent = '蓝色区域会被局部重绘。';
  });
  maskPreviewCanvas.addEventListener('pointermove', (event) => {
    if (drawing) drawTo(pointFromEvent(event));
  });
  const stopDrawing = () => {
    drawing = false;
    lastPoint = null;
  };
  maskPreviewCanvas.addEventListener('pointerup', stopDrawing);
  maskPreviewCanvas.addEventListener('pointercancel', stopDrawing);

  if (imageBlob && typeof URL?.createObjectURL === 'function') {
    sourceUrl = URL.createObjectURL(imageBlob);
    image = new Image();
    image.onload = () => {
      imageReady = true;
      for (const canvas of [imageCanvas, maskCanvas, maskPreviewCanvas]) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      imageCanvas.getContext('2d').drawImage(image, 0, 0);
      status.textContent = '请在底图上涂出要重绘的区域。';
      redrawMaskPreview();
      URL.revokeObjectURL(sourceUrl);
      sourceUrl = null;
    };
    image.onerror = () => {
      status.textContent = '底图读取失败，无法创建遮罩。';
    };
    image.src = sourceUrl;
  } else {
    status.textContent = '浏览器不支持读取底图。';
  }

  return {
    body,
    hasMask: () => hasMask && imageReady,
    async toBlob() {
      if (!imageReady) return null;
      return new Promise((resolve) => maskCanvas.toBlob(resolve, 'image/png'));
    },
    destroy() {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
      image?.remove?.();
    },
  };
}
