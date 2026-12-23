// An SVG file as the drawing it is. As an image it can neither run anything nor load anything.

const SMALLEST = 256;

export function drawing(text) {
  const box = Object.assign(document.createElement('div'), { className: 'drawing' });
  box.append(Object.assign(document.createElement('img'), { alt: '', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` }));
  return box;
}

/** Icons are drawn larger than they are, to be seen. What cannot be drawn gives way to `source()`, the file as written. */
export async function fitDrawing(root, source) {
  const box = root.querySelector('.drawing');
  const image = box?.firstElementChild;
  if (!image) return;
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    image.style.width = `${width * Math.max(1, SMALLEST / Math.max(width, height))}px`;
  } catch {
    box.replaceWith(source());
  }
}
