(() => {
  'use strict';
  const journey = document.querySelector('.journey');
  const art = journey.querySelector('.journey-art');
  const chapters = [...journey.querySelectorAll('.journey-chapter')];
  const copies = chapters.map(chapter => chapter.querySelector('.chapter-copy'));
  const links = [...journey.querySelectorAll('.journey-nav a')];
  const next = journey.querySelector('.next-chapter');
  const workpapers = journey.querySelector('.workpapers-cut');
  const mast = journey.querySelector('.journey-mast');
  const rail = journey.querySelector('.journey-rail');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const track = document.createElement('div');
  track.className = 'tape-track';
  art.append(track);

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  let frame = 0, current = -1, introStart = null;
  let needsMeasure = true, stops = [], height = 0, maxTravel = 0, pinCopy = true;
  const surfaces = [];
  chapters.forEach((chapter, i) => {
    const img = chapter.querySelector('.material-plate');
    const scene = document.createElement('div');
    scene.className = 'tape-scene';
    scene.append(img);
    track.append(scene);
    function ready() {
      if (!img.naturalWidth) return;
      const surface = window.createTapeSurface?.(img, chapter.id);
      if (!surface) return;
      surfaces[i] = surface;
      surface.canvas.className = 'tape-surface';
      surface.canvas.hidden = true;
      scene.append(surface.canvas);
      if (i === 0 && !location.hash && window.scrollY < 1 && !reduced.matches) introStart = performance.now();
      refresh();
    }
    if (img.complete) queueMicrotask(ready);
    else img.addEventListener('load', ready, {once:true});
  });
  journey.classList.add('is-enhanced');

  function measure() {
    height = Math.max(1, art.clientHeight);
    const top = journey.getBoundingClientRect().top;
    stops = chapters.map(chapter => {
      const rect = chapter.getBoundingClientRect();
      return rect.top - top + (rect.height - height) / 2;
    });
    maxTravel = Math.max(0, journey.offsetHeight - height);
    const room = height - mast.offsetHeight - rail.offsetHeight;
    pinCopy = copies.every(copy => copy.offsetHeight + 16 <= room);
    journey.classList.toggle('is-pinned', pinCopy);
    needsMeasure = false;
  }

  function select(index) {
    chapters.forEach((chapter, i) => {
      chapter.classList.toggle('is-current', i === index);
      if (i === index) links[i].setAttribute('aria-current', 'location');
      else links[i].removeAttribute('aria-current');
    });
    const panel = document.getElementById(chapters[index].dataset.workpaper);
    workpapers.href = '#' + panel.id;
    workpapers.setAttribute('aria-label', 'Workpapers: ' + panel.querySelector('h3').textContent);
    const following = chapters[index + 1];
    next.style.visibility = following ? '' : 'hidden';
    if (following) {
      next.href = '#' + following.id;
      next.setAttribute('aria-label', 'Next chapter: ' + links[index + 1].textContent);
    }
    current = index;
  }

  function paint(now) {
    if (needsMeasure) measure();
    const top = journey.getBoundingClientRect().top;
    const scroll = clamp(-top, 0, maxTravel);
    let before = 0;
    while (before < stops.length - 2 && scroll >= stops[before + 1]) before++;
    const progress = clamp((scroll - stops[before]) / Math.max(1, stops[before + 1] - stops[before]), 0, 1);
    const index = before + Number(progress >= .5);
    if (index !== current) select(index);
    if (pinCopy) {
      copies[index].style.setProperty('--pin-offset', (scroll - stops[index]) + 'px');
    }

    // Advance two opaque frames edge-to-edge so the holes in two reels never double up.
    const travel = clamp((progress - .28) / .44, 0, 1);
    const position = reduced.matches ? index : before + travel * travel * (3 - 2 * travel);
    track.style.transform = 'translate3d(0,' + (-position * 100) + '%,0)';
    const inView = top < innerHeight && top + journey.offsetHeight > 0;
    const intro = introStart === null ? 0 : clamp(1 - (now - introStart) / 850, 0, 1);
    if (!intro || index !== 0 || reduced.matches || !inView) introStart = null;

    surfaces.forEach((surface, i) => {
      let phase = clamp((scroll - stops[i]) / (height * .56), -1, 1);
      if (i === chapters.length - 1) phase = Math.min(phase, 0);
      if (i === 0 && introStart !== null) phase -= .48 * intro * intro;
      const moving = inView && !reduced.matches && Math.abs(position - i) < 1 && Math.abs(phase) > .001;
      if (moving) surface.draw(phase);
      surface.canvas.hidden = !moving;
    });
    if (introStart !== null && !frame && !document.hidden) {
      frame = requestAnimationFrame(time => {
        frame = 0;
        paint(time);
      });
    }
  }

  // Some embedded readers deliver scroll events while animation frames are suspended.
  function refresh() {
    paint(performance.now());
  }
  function resize() {
    needsMeasure = true;
    refresh();
  }
  window.addEventListener('scroll', refresh, {passive:true});
  window.addEventListener('resize', resize);
  window.addEventListener('pageshow', resize);
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    frame = 0;
    introStart = null;
    resize();
  });
  reduced.addEventListener('change', refresh);
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(resize);
    [...chapters, ...copies, art, mast, rail].forEach(el => observer.observe(el));
  }
  refresh();
})();
