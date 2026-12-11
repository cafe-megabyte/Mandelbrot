// "Centre minibrot" (menu): finds the largest minibrot near the centre of the
// view, marks it on the current image and asks before moving there. The search
// runs in its own worker with its own module (web/nucleus-worker.js,
// nucleus.wasm), started on demand and ended when the dialog closes; the render
// workers, their engines and the current frame are never involved.
// Unique worker URLs: WebKit merges concurrent loads of one URL and the merged
// loads bypass the service worker, so they fail offline (see app.js).
let nucleusWorkerSerial = 0;
// Below this size in CSS pixels the frame is marked with a plus instead.
const SMALLEST_FRAME = 16;
const COPY = {
  en: {
    label: 'Centre minibrot', searching: 'Looking for a minibrot near the centre…', cancel: 'Cancel', centre: 'Centre',
    found: 'Minibrot of period {p}', zoom: 'Zoom {from} → {to}', none: 'No minibrot found near the centre.',
    failed: "The search didn't work.", ok: 'OK'
  },
  de: {
    label: 'Minibrot zentrieren', searching: 'Suche ein Minibrot nahe der Bildmitte…', cancel: 'Abbrechen', centre: 'Zentrieren',
    found: 'Minibrot der Periode {p}', zoom: 'Zoom {from} → {to}', none: 'Kein Minibrot nahe der Bildmitte gefunden.',
    failed: 'Die Suche hat nicht funktioniert.', ok: 'OK'
  }
};
// The marker is drawn twice, dark and wide below, white and narrow on top: it
// stays visible on any colour, from black interiors to white B/W images.
const STYLE = `
dialog.mandelbrot-nucleus{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;
  background:transparent;overflow:hidden;color-scheme:dark;touch-action:none;outline:none;
  font:400 15px/1.4 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#f4f7ff}
dialog.mandelbrot-nucleus::backdrop{background:transparent}
.mandelbrot-nucleus svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
.mandelbrot-nucleus .mn-under{fill:none;stroke:rgba(0,0,0,.8);stroke-width:7;stroke-linecap:round;stroke-linejoin:round}
.mandelbrot-nucleus .mn-over{fill:none;stroke:#fff;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
.mandelbrot-nucleus .mn-panel{position:absolute;left:50%;transform:translateX(-50%);width:min(420px,calc(100% - 32px));box-sizing:border-box;
  padding:14px 18px 16px;border:1px solid rgba(255,255,255,.18);border-radius:14px;background:#15171d;box-shadow:0 8px 40px rgba(0,0,0,.6);
  bottom:calc(16px + env(safe-area-inset-bottom))}
.mandelbrot-nucleus.mn-top .mn-panel{bottom:auto;top:calc(16px + env(safe-area-inset-top))}
.mandelbrot-nucleus p{margin:0}
.mandelbrot-nucleus .mn-detail{margin-top:2px;font-size:13px;color:rgba(244,247,255,.75);font-variant-numeric:tabular-nums}
.mandelbrot-nucleus .mn-buttons{display:flex;gap:10px;justify-content:flex-end;margin-top:14px}
.mandelbrot-nucleus button{min-height:40px;padding:0 18px;border-radius:8px;border:1px solid rgba(255,255,255,.25);background:none;
  color:inherit;font:inherit;cursor:pointer}
.mandelbrot-nucleus button.mn-primary{background:#b4ffff;border-color:#b4ffff;color:#05262a;font-weight:500}
.mandelbrot-nucleus :focus-visible{outline:2px solid #b4ffff;outline-offset:2px}`;

// api: language, document, window, root (the viewport element), module() (a
// promise of the compiled nucleus.wasm), request() (the search request for the
// current view and its revision), apply(result, request) (show the result).
export function createMinibrotCentring(api) {
  const text = COPY[api.language] || COPY.en, documentRef = api.document || document, windowRef = api.window || window;
  const numberFormat = new Intl.NumberFormat(api.language === 'de' ? 'de-DE' : 'en-US', {maximumFractionDigits: 1});
  let style, dialog, svg, message, detail, buttons, worker = null, search = 0, disposed = false;

  function build() {
    style = documentRef.createElement('style'); style.textContent = STYLE; documentRef.head.append(style);
    dialog = documentRef.createElement('dialog'); dialog.className = 'mandelbrot-nucleus';
    dialog.setAttribute('lang', api.language); dialog.setAttribute('aria-label', text.label);
    svg = documentRef.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('aria-hidden', 'true');
    const panel = documentRef.createElement('div'); panel.className = 'mn-panel'; panel.setAttribute('role', 'status');
    message = documentRef.createElement('p');
    detail = documentRef.createElement('p'); detail.className = 'mn-detail';
    buttons = documentRef.createElement('div'); buttons.className = 'mn-buttons';
    panel.append(message, detail, buttons); dialog.append(svg, panel); documentRef.body.append(dialog);
    dialog.addEventListener('close', closed);
    // Neither the page nor the fractal behind it may zoom or pan.
    for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'touchmove', 'wheel'])
      dialog.addEventListener(type, event => event.preventDefault(), {passive: false});
  }
  function button(label, action, primary) {
    const element = documentRef.createElement('button'); element.type = 'button'; element.textContent = label;
    if (primary) element.className = 'mn-primary';
    element.addEventListener('click', action); buttons.append(element); return element;
  }
  function state(main, secondary = '') {
    message.textContent = main; detail.textContent = secondary; detail.hidden = !secondary;
    buttons.replaceChildren(); svg.replaceChildren(); dialog.classList.remove('mn-top');
  }

  async function open() {
    if (disposed || dialog?.open) return;
    if (!dialog) build();
    const request = api.request(), id = ++search;
    state(text.searching);
    button(text.cancel, close).focus();
    dialog.showModal();
    // A rotation or resize changes the frame the result was computed for.
    windowRef.addEventListener('resize', close);
    try {
      const module = await api.module();
      if (id !== search || !dialog.open) return;
      worker = new Worker(new URL(`./nucleus-worker.js?worker=${++nucleusWorkerSerial}`, import.meta.url), {type: 'module'});
      worker.onmessage = ({data}) => { if (id === search && data.id === id) received(data, request); };
      worker.onerror = event => { if (id === search) failed(new Error(event.message || 'Nucleus worker failed')); };
      worker.postMessage({type: 'search', id, module, request: request.search});
    } catch (error) { if (id === search) failed(error); }
  }
  function received(data, request) {
    stopWorker();
    if (data.type === 'error') { failed(new Error(data.message)); return; }
    if (!data.found) { state(text.none); button(text.ok, close, true).focus(); return; }
    const from = numberFormat.format(request.search.zoom), to = numberFormat.format(Number(data.zoom));
    state(text.found.replace('{p}', numberFormat.format(data.period)), text.zoom.replace('{from}', from).replace('{to}', to));
    mark(data);
    button(text.cancel, close);
    button(text.centre, () => { close(); api.apply(data, request); }, true).focus();
  }
  function failed(error) {
    console.error('Mandelbrot minibrot search:', error);
    stopWorker();
    state(text.failed); button(text.ok, close, true).focus();
  }
  // The marker is given in fractions of the screen around its centre.
  function mark({marker}) {
    const rect = api.root.getBoundingClientRect();
    const x = rect.left + rect.width * (0.5 + marker.x), y = rect.top + rect.height * (0.5 - marker.y);
    const width = marker.width * rect.width, height = marker.height * rect.height;
    let shape;
    if (width >= SMALLEST_FRAME || height >= SMALLEST_FRAME) {
      shape = documentRef.createElementNS('http://www.w3.org/2000/svg', 'rect');
      for (const [name, value] of [['x', x - width / 2], ['y', y - height / 2], ['width', width], ['height', height], ['rx', 2]])
        shape.setAttribute(name, String(value));
    } else {
      // A plus with an open centre, so the tiny minibrot itself stays visible.
      const gap = 7, arm = 32;
      shape = documentRef.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('d', `M${x - arm} ${y}H${x - gap}M${x + gap} ${y}H${x + arm}M${x} ${y - arm}V${y - gap}M${x} ${y + gap}V${y + arm}`);
    }
    for (const name of ['mn-under', 'mn-over']) {
      const copy = shape.cloneNode(); copy.setAttribute('class', name); svg.append(copy);
    }
    // Keep the panel away from the marker.
    dialog.classList.toggle('mn-top', y > rect.top + rect.height * 0.55);
  }
  function stopWorker() { worker?.terminate(); worker = null; }
  function close() { if (dialog?.open) dialog.close(); }
  function closed() {
    ++search; stopWorker(); windowRef.removeEventListener('resize', close);
    svg.replaceChildren();
  }
  return {
    open, close, isOpen: () => !!dialog?.open,
    dispose() {
      if (disposed) return;
      close(); disposed = true; stopWorker();
      dialog?.remove(); style?.remove(); dialog = style = null;
    }
  };
}
