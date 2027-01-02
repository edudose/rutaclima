/* RutaClima Trayectos: guardado local, para abrir la app sin señal o con señal mala.
   La página y el pronóstico se piden siempre primero a la red, y lo que llega bien y entero se guarda. Se usa la última
   copia guardada si la red falla, si el servidor contesta con un error suyo (5xx), si la descarga se corta, o si la
   respuesta tarda más de ESPERA_MS en empezar o más de ESPERA_TODO_MS en terminar. Después de una falla así, por MALA_MS
   lo demás se contesta directo con la copia (la red se sigue probando por detrás, y lo que llegue se guarda).
   Sin copia guardada se sigue esperando a la red, salvo los datos sin los que la app igual abre: esos se dan por no
   disponibles al vencer el plazo. El pronóstico guardado se entrega con la marca x-rc-guardado, para que la página avise
   que no es de ahora. No se guarda nada de quien usa la app: sólo los archivos del sitio y las letras. */
const CACHE = "rutaclima-v2", ESPERA_MS = 10000, ESPERA_TODO_MS = 40000, MALA_MS = 30000;
/* el pronóstico también se guarda al instalar: quien abre la app una sola vez con señal ya puede usarla sin ella */
const BASE = ["./", "ciclo.json", "manifest.webmanifest", "icono-192.png", "icono-512.png", "icono-180.png", "maplibre-gl.js", "maplibre-gl.css"];
const clave = (u) => u.origin + (u.pathname.endsWith("/index.html") ? u.pathname.slice(0, -10) : u.pathname);
/* la página y los datos sirven sólo enteros: una descarga cortada cuenta como falla */
const ENTERO = (u) => /(\/|\.html|\.json)$/.test(u.pathname);
/* los datos sin los que la app igual abre (clausuras, lluvia caída, río...): todo .json menos el pronóstico */
const OPCIONAL = (u) => u.pathname.endsWith(".json") && !u.pathname.endsWith("ciclo.json");
let mala = 0;      /* cuándo fue la última vez que hubo que recurrir a la copia */

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
/* la copia guardada, o nada. El pronóstico va marcado */
function guardada(u) {
  return caches.match(clave(u)).then((g) => {
    if (!g || !u.pathname.endsWith("ciclo.json")) return g || null;
    const h = new Headers(g.headers);
    h.set("x-rc-guardado", "1");
    return g.blob().then((b) => new Response(b, { status: 200, headers: h }));
  });
}
const tras = (ms) => new Promise((s) => setTimeout(s, ms));
function deLaRed(e, r, u) {
  let empezo = false, termino = false;
  const red = fetch(r).then(async (resp) => {
    empezo = true;
    if (resp.status >= 500) throw new Error("HTTP " + resp.status);
    const c = await caches.open(CACHE);
    if (resp.ok) {
      if (ENTERO(u)) await resp.clone().arrayBuffer();
      await c.put(clave(u), resp.clone());
      mala = 0;
    } else if (resp.status === 404 && OPCIONAL(u) && !(await c.match(clave(u)))) {
      await c.put(clave(u), resp.clone());      /* «ese dato no existe» también se recuerda, si no había uno bueno */
    }
    termino = true;
    return resp;
  });
  e.waitUntil(red.catch(() => null));        /* aunque ya se haya contestado con la copia, lo que llegue se guarda */
  /* la red y, si falla en cualquier momento, la copia: los dos relojes también terminan acá, nunca en la red sola */
  const segura = red.catch((x) => { mala = Date.now(); return guardada(u).then((g) => g || Promise.reject(x)); });
  const sinDato = () => new Response(null, { status: 504, statusText: "sin respuesta" });
  const lenta = (ms, si) => tras(ms).then(() => {
    if (!si()) return segura;
    mala = Date.now();
    return guardada(u).then((g) => g || (OPCIONAL(u) ? sinDato() : segura));
  });
  const carrera = () => Promise.race([segura, lenta(ESPERA_MS, () => !empezo), lenta(ESPERA_TODO_MS, () => !termino)]);
  /* la red viene fallando: primero la copia, si hay */
  const resp = Date.now() - mala < MALA_MS ? guardada(u).then((g) => g || carrera()) : carrera();
  return resp.catch(() => Response.error());
}
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET") return;
  /* el mapa de fondo se lee de a pedazos de un archivo grande: esos pedidos no se guardan ni se tocan */
  if (r.headers.has("range") || u.pathname.endsWith(".pmtiles")) return;
  if (u.origin === self.location.origin) e.respondWith(deLaRed(e, r, u));
  else if (/(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith(caches.match(r).then((g) => g || fetch(r).then((resp) => {
      if (!resp.ok && resp.type !== "opaque") return resp;      /* una respuesta mala no se guarda */
      const copia = resp.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(r, copia)));
      return resp;
    })));
  }
});
