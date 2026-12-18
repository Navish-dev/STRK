// Relative point density: sum a Gaussian kernel per event on a half-resolution
// grid. Do not normalize by population or interpret these values as risk.
class DensityLayer extends L.Layer {
  constructor(events) {
    super();
    this.events = events;
  }
  onAdd(map) {
    this.canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide density", map.getPane("overlayPane"));
    this.draw();
  }
  onRemove() {
    this.canvas.remove();
  }
  getEvents() {
    return { moveend: this.draw, resize: this.draw };
  }
  draw() {
    const canvas = this.canvas;
    const size = this._map.getSize();
    if (!size.x || !size.y) return;
    L.DomUtil.setPosition(canvas, this._map.containerPointToLayerPoint([0, 0]));
    const w = canvas.width = Math.ceil(size.x / 2);
    const h = canvas.height = Math.ceil(size.y / 2);
    canvas.style.width = size.x + "px";
    canvas.style.height = size.y + "px";
    const density = new Float32Array(w * h);
    const kernel = Array.from({length: 31}, (_, i) => Math.exp(-((i - 15) ** 2) / 50));
    let peak = 0;
    for (const event of this.events) {
      const p = this._map.latLngToContainerPoint([event.lat, event.lon]);
      const x = Math.round(p.x / 2), y = Math.round(p.y / 2);
      for (let j = Math.max(0, y - 15); j <= Math.min(h - 1, y + 15); j++) {
        for (let i = Math.max(0, x - 15); i <= Math.min(w - 1, x + 15); i++) {
          const at = j * w + i;
          density[at] += kernel[j - y + 15] * kernel[i - x + 15];
          peak = Math.max(peak, density[at]);
        }
      }
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    if (!peak) return;
    const image = ctx.createImageData(w, h);
    const colors = [[44, 107, 255], [26, 218, 222], [255, 227, 79], [255, 59, 29]];
    density.forEach((v, i) => {
      if (!v) return;
      const t = Math.sqrt(v / peak) * 3;
      const k = Math.min(2, Math.floor(t));
      for (let c = 0; c < 3; c++)
        image.data[4 * i + c] = colors[k][c] + (colors[k + 1][c] - colors[k][c]) * (t - k);
      image.data[4 * i + 3] = Math.min(235, t * 210);
    });
    ctx.putImageData(image, 0, 0);
  }
}
