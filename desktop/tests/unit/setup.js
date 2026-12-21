// jsdom has no layout; CodeMirror measures text ranges after each update.
Range.prototype.getClientRects = () => [];
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
