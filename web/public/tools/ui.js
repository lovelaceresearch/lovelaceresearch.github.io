// Shared behaviour of the small tools: theme, the top bar, sliders, choices and the toast.
(() => {
  const $ = s => document.querySelector(s);

  // ---- theme: D toggles it. The choice is the main page's too, and picking what the system uses goes back to following it
  const DARK = matchMedia('(prefers-color-scheme: dark)');
  const setTheme = t => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
  try { const t = localStorage.getItem('emex-theme'); if (t === 'light' || t === 'dark') setTheme(t); } catch (e) {}
  addEventListener('keydown', e => {
    if (e.code !== 'KeyD' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.closest?.('input:not([type=range]):not([type=checkbox]),textarea,select')) return;
    const sys = DARK.matches ? 'dark' : 'light', next = (document.documentElement.dataset.theme || sys) === 'dark' ? 'light' : 'dark', own = next === sys ? null : next;
    setTheme(own);
    try { if (own) localStorage.setItem('emex-theme', own); else localStorage.removeItem('emex-theme'); } catch (e) {}
  });

  // ---- the top bar
  const MARK = '<svg width="16" height="16" viewBox="0 0 800 800" fill="currentColor" aria-hidden="true"><path d="M392.767 534.35L512.975 414.142L640.254 541.421L509.439 672.236C473.169 708.506 455.034 726.642 434.449 734.236C412.111 742.477 387.565 742.477 365.226 734.236C344.641 726.642 326.506 708.506 290.236 672.236L18 400L138.208 279.792L392.767 534.35ZM290.236 127.764C326.506 91.4937 344.642 73.359 365.227 65.765C387.565 57.5238 412.111 57.5238 434.45 65.765C455.034 73.3591 473.169 91.494 509.439 127.764L781.675 400L661.467 520.208L406.909 265.65L286.701 385.858L159.421 258.579L290.236 127.764Z"/></svg>';
  const TOOLS = [['avif', 'AVIF'], ['gradient', 'Gradient'], ['frame', 'Frame'], ['opening', 'Opening'], ['render', 'Render']];
  function topBar(current) {
    // inside the main page's frame the bar is the page's own: this one stays out
    if (new URLSearchParams(location.search).has('embed')) { document.documentElement.classList.add('embedded'); return; }
    const bar = document.createElement('header');
    bar.className = 'top';
    bar.innerHTML = `<div class="blk"><a class="mark" href="/" aria-label="Lovelace" title="Lovelace">${MARK}</a></div>
      <nav class="blk" aria-label="Tools"><i class="ind" aria-hidden="true"></i>${TOOLS.map(([id, name]) => `<a href="/tools/${id}"${id === current ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav>`;
    document.body.prepend(bar);
    // put the mark under the current tool (again once the font has arrived, as it sets the widths)
    const mark = bar.querySelector('.ind'), here = bar.querySelector('[aria-current=page]');
    const place = () => { if (!here) return; mark.style.width = `${here.offsetWidth}px`; mark.style.transform = `translateX(${here.offsetLeft}px)`;
      const nav = here.parentElement; if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here.offsetLeft + here.offsetWidth / 2 - nav.clientWidth / 2; };   // a narrow phone scrolls the bar: keep the current tool in view
    // start where the mark was on the page we came from, then let it slide over
    let from = null; try { from = sessionStorage.getItem('tool-mark'); sessionStorage.setItem('tool-mark', current); } catch (e) {}
    const start = bar.querySelector(`[href="/tools/${from}"]`) || here;
    const ready = () => {
      mark.style.transition = 'none'; mark.style.width = `${start.offsetWidth}px`; mark.style.transform = `translateX(${start.offsetLeft}px)`; mark.offsetWidth; mark.style.transition = ''; place();
      // its label turns dark only as the mark gets there
      if (start !== here) here.animate([{ color: 'var(--text-muted)' }, { color: 'var(--text-muted)', offset: .35 }, { color: 'var(--surface-1)' }], { duration: 280 });
    };
    document.fonts ? document.fonts.ready.then(ready) : ready();
  }

  // ---- sliders draw how far they have travelled
  const fill = el => el.style.setProperty('--p', `${100 * (el.value - (el.min || 0)) / ((el.max || 100) - (el.min || 0))}%`);
  addEventListener('input', e => { if (e.target.type === 'range') fill(e.target); }, true);
  const fillAll = (root = document) => root.querySelectorAll('input[type=range]').forEach(fill);

  // ---- one of a few: buttons with data-value inside .seg
  function choose(group, value) { group.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.value === String(value)))); }
  function segment(group, onPick) {
    group.addEventListener('click', e => { const b = e.target.closest('button[data-value]'); if (!b || b.disabled) return; choose(group, b.dataset.value); onPick(b.dataset.value); });
  }

  let toastTimer = 0;
  function toast(message, ms = 1800) {
    const el = $('#toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  window.UI = { topBar, fill, fillAll, segment, choose, toast };
})();
