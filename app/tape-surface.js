/* Advance punched marks along the photographed tape; the light and reader stay put. */
(() => {
  'use strict';

  // Cross-sections of each tape in its 1024 × 508 photograph: [row, left edge, right edge].
  // On the blue reader, row coordinates follow the sloping read head.
  const surfaces = {
    contracts: {travel: 136, rows: [[7,679,850],[23,640,816],[48,606,791],[82,575,757],
      [128,549,734],[192,516,716],[256,479,690],[320,443,659],[384,399,619],
      [427,359,579],[457,324,551],[478,289,519],[493,249,492],[499,236,477]]},
    usage: {travel: 81, shear: .2, rows: [[10,571,943],[32,543,935],[64,494,929],
      [96,468,919],[128,446,910],[160,431,902],[192,423,896],[224,417,894],
      [256,418,896],[276,422,898],[291,430,902]]},
    reconciliation: {travel: 147, rows: [[0,780,952],[32,745,925],[64,719,902],
      [100,696,882],[160,667,863],[224,643,848],[288,626,835],[352,609,823],
      [420,594,813],[464,582,806],[508,570,797]]}
  };

  function buffer() {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 508;
    return c;
  }

  function createTapeSurface(image, chapterId) {
    const spec = surfaces[chapterId];
    if (!spec || !image || image.naturalWidth !== 1024 || image.naturalHeight !== 508) return null;
    const canvas = buffer();
    const output = canvas.getContext('2d');
    if (!output) return null;

    const shear = spec.shear || 0;
    const anchor = 400 * shear;
    const flat = buffer();
    const fc = flat.getContext('2d');
    if (!fc) return null;
    fc.setTransform(1, -shear, 0, 1, 0, anchor);
    fc.drawImage(image, 0, 0);

    const rows = spec.rows;
    const top = rows[0][0], end = rows[rows.length - 1][0];
    function edges(y) {
      let i = 1;
      while (i < rows.length - 1 && rows[i][0] < y) i++;
      const [a, al, ar] = rows[i-1], [b, bl, br] = rows[i];
      const t = (y-a)/(b-a);
      return [al + (bl-al)*t, ar + (br-ar)*t];
    }

    const moving = buffer();
    const mc = moving.getContext('2d');
    // The flat middle is opaque. Only bare margins feather into the fixed photograph.
    const mask = buffer();
    const oc = mask.getContext('2d');
    if (!mc || !oc) return null;
    const bands = [];
    for (let y = top; y < end; y += 2) {
      const bottom = Math.min(y + 2, end);
      const [l,r] = edges((y+bottom)/2);
      const blend = oc.createLinearGradient(l,0,r,0);
      blend.addColorStop(0,'transparent');
      blend.addColorStop(.075,'black');
      blend.addColorStop(.925,'black');
      blend.addColorStop(1,'transparent');
      oc.fillStyle = blend;
      oc.fillRect(l,y,r-l,bottom-y);
      bands.push({y, bottom, l, width:r-l,
        advance:spec.travel*Math.sin(Math.PI*(y-top)/(end-top)),
        nextAdvance:spec.travel*Math.sin(Math.PI*(bottom-top)/(end-top))});
    }
    let last;
    function draw(phase) {
      const step = Math.round(300 * Math.max(-1, Math.min(1, phase))) / 300;
      if (step === last) return;
      last = step;
      output.drawImage(image, 0, 0);
      if (!step) return;
      mc.clearRect(0,0,1024,508);
      for (const band of bands) {
        const src = band.y - step*band.advance;
        const srcEnd = band.bottom - step*band.nextAdvance;
        const [left,right] = edges((src+srcEnd)/2);
        mc.drawImage(flat, left,src,right-left,srcEnd-src,band.l,band.y,band.width,band.bottom-band.y);
      }
      mc.globalCompositeOperation = 'destination-in';
      mc.drawImage(mask,0,0);
      mc.globalCompositeOperation = 'source-over';
      output.save();
      output.setTransform(1,shear,0,1,0,-anchor);
      output.drawImage(moving,0,0);
      output.restore();
    }
    draw(0);
    return {canvas, draw};
  }

  window.createTapeSurface = createTapeSurface;
})();
