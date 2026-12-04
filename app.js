/* GOLF TOUR MDQ — aplicación */
(function () {
'use strict';

var VERSION = 'v110';                     // tiene que coincidir con el CACHE del sw.js
var LS = { ses: 'gtm-sesion', est: 'gtm-estado', cola: 'gtm-cola', ui: 'gtm-ui' };
var API = (window.GTM_CONFIG && window.GTM_CONFIG.api) || '';

var SES = leerLS(LS.ses, null);          // { token, matricula }
var E   = leerLS(LS.est, null);          // último estado conocido del servidor
var COLA = leerLS(LS.cola, []);          // golpes pendientes de sincronizar
var UI = Object.assign({ tab: 'posiciones', cancha: null, canchaLb: 'general',
  metrica: 'neto', hoyo: 0, vistaTc: 'bruto', editando: null, ingreso: 'entrar', canchaRyder: null,
  modoCarga: 'linea', lineas: {},
  jugador: null }, leerLS(LS.ui, {}));

var sincronizando = false, ultimoError = '', reloj = null, promptInstalar = null;
/* Orden de las respuestas (28/11): cada pedido lleva un número. Si una respuesta
   vieja llega después de una más nueva (señal floja, o el reloj justo mientras se
   subía un golpe), ya no pisa la pantalla con datos de antes. */
var PEDIDOS = 0, ULTIMO_ADOPTADO = 0, ESCRIBIENDO = 0;
var TEST = leerLS('gtm-test-on', false);
var PEDIDOS = null;                  // pedidos de contraseña que ve el organizador
var PARTIDAS = null;                 // historial de partidas rápidas
var PROD = null;                     // acá se guarda el estado real mientras estás en testeo

function leerLS(k, def) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
function guardarLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function guardarUI() { guardarLS(LS.ui, UI); }

/* ============ utilidades ============ */
var MARCA = '<img class="escudo-logo" src="escudo.png" alt=""><span>Ryder <b>MDQ</b></span>';
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function signo(n) { return n === 0 ? 'E' : (n > 0 ? '+' + n : String(n)); }
function nombreCorto(n) { n = String(n || ''); return n.length <= 14 ? n : n.split(' ')[0]; }
function hora(iso) { var d = new Date(iso); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }

function jugador(mat) {
  if (!E) return null;
  for (var i = 0; i < E.jugadores.length; i++) if (String(E.jugadores[i].matricula) === String(mat)) return E.jugadores[i];
  return null;
}
function cancha(id) {
  if (!E) return null;
  for (var i = 0; i < E.canchas.length; i++) if (E.canchas[i].id === id) return E.canchas[i];
  return null;
}
function canchaActual() { return cancha(UI.cancha) || (E && E.canchas[0]) || null; }
function yo() {
  if (TEST) return jugador(UI.yoTest) || (E && E.jugadores[0]) || null;
  return SES ? jugador(SES.matricula) : null;
}
function esAdmin() { var y = yo(); return !!y && y.rol === 'admin'; }
/* Capitanes: los nombra el organizador. Cada uno arma las líneas de su equipo
   (rojo = Team USA = lado usa; azul = Team Europe = lado eur). */
function capitanDe(mat) {
  var eq = (E && E.equipos) || {};
  if (mat && eq.rojo && String(eq.rojo.capitan || '') === String(mat)) return 'rojo';
  if (mat && eq.azul && String(eq.azul.capitan || '') === String(mat)) return 'azul';
  return null;
}
// Cualquiera con sesión arma una línea: elige a los cuatro y arranca a anotar.
function puedeArmar(lado) { return !!yo(); }
/* La tarjeta propia siempre. La de otro, si juega un partido de esa cancha:
   cuando ya están armadas las líneas, cualquiera puede anotar cualquier línea
   (una sola persona puede llevar las cuatro). Codigo.gs aplica la misma regla. */
function puedeEditar(mat, cid) {
  var y = yo();
  if (!y) return false;
  if (String(mat) === String(y.matricula)) return true;
  var c = cid || (canchaActual() || {}).id;
  return !!c && partidosDe(c).some(function (m) { return enPartido(m, mat); });
}
/* La línea es el grupo que sale junto, y depende de la modalidad del día:
   - four-ball y foursome: el partido, 2 contra 2;
   - singles: salen dos partidos juntos, el 1 con el 2, el 3 con el 4 y el 5 con el 6;
   - scramble: cada trío sale en su propia línea, con los de su equipo; el trío
     rival juega en otra línea y el partido se define por el neto de cada uno. */
function numPartido(m, k) { var n = parseInt(String(m.id).split('-').pop(), 10); return isNaN(n) ? k + 1 : n; }
/* La modalidad la manda la cancha: si un partido quedó guardado con otra (Miramar se
   armó como foursome antes de pasar a four-ball, 18/11), vale la de la cancha. */
function fmtDe(m, c) { c = c || cancha(m.cancha); return (c && c.formato) || m.formato || ''; }
function partidosDeLinea(cid, mat) {
  var m = partidoDe(cid, mat);
  if (!m) return [];
  var fmt = fmtDe(m, cancha(cid));
  if (fmt !== 'singles') return [m];
  var ms = partidosDe(cid), g = Math.ceil(numPartido(m, ms.indexOf(m)) / 2);
  return ms.filter(function (x, q) { return Math.ceil(numPartido(x, q) / 2) === g; });
}
// Todas las líneas de la cancha, en el orden en que salen.
function lineasDe(cid) {
  var c = cancha(cid), out = [], grupos = {};
  partidosDe(cid).forEach(function (m, k) {
    var fmt = fmtDe(m, c), cupo = cuposFmt(fmt)[1];
    if (m.usa.length < cupo || m.eur.length < cupo) return;     // línea a medio armar: todavía no se anota
    if (fmt === 'scramble') { out.push({ ms: [m], lado: 'usa' }); out.push({ ms: [m], lado: 'eur' }); return; }
    if (fmt === 'singles') {
      var g = Math.ceil(numPartido(m, k) / 2);
      if (grupos[g]) { grupos[g].ms.push(m); return; }
      out.push(grupos[g] = { ms: [m] });
      return;
    }
    out.push({ ms: [m] });
  });
  return out;
}
function matsDeLinea(l) {
  return l.lado ? l.ms[0][l.lado].slice() : l.ms.reduce(function (a, m) { return a.concat(m.usa, m.eur); }, []);
}
function lineaDe(cid, mat) {
  var ls = lineasDe(cid);
  for (var k = 0; k < ls.length; k++) if (matsDeLinea(ls[k]).indexOf(String(mat)) >= 0) return k;
  return -1;
}
/* La línea que se está anotando en esa cancha: la que eligió en Cargar; si no
   eligió ninguna, la suya; y si no juega, la primera. */
function lineaSel(cid) {
  var ls = lineasDe(cid), y = yo();
  var k = UI.lineas && UI.lineas[cid] != null ? Number(UI.lineas[cid]) : -1;
  if (!(k >= 0 && k < ls.length)) k = y ? lineaDe(cid, y.matricula) : -1;
  if (k < 0) k = 0;
  return { k: k, l: ls[k] || null, ls: ls };
}
function enPartido(m, mat) {
  return m.usa.concat(m.eur).some(function (x) { return String(x) === String(mat); });
}
function jugadoresDeLinea(m) {
  return m.usa.concat(m.eur).map(jugador).filter(Boolean);
}
function nombreEquipo(k) { return (E && E.equipos && E.equipos[k] && E.equipos[k].nombre) || (k === 'azul' ? 'Azul' : 'Rojo'); }
function claseEq(j) { return j && j.equipo === 'azul' ? ' eq-azul' : (j && j.equipo === 'rojo' ? ' eq-rojo' : ''); }
function claseTxt(j) { return j && j.equipo === 'azul' ? ' txt-azul' : (j && j.equipo === 'rojo' ? ' txt-rojo' : ''); }
/* Fotos: viven en el Drive del organizador y en la planilla queda solo el id, así
   que se ven en todos los celulares. En el testeo los jugadores son inventados:
   cada uno muestra la foto del jugador REAL con el mismo apodo (o nombre). */
function sinTildes(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase(); }
function jugadorReal(j) {
  if (!TEST || !j || !PROD || !PROD.jugadores) return null;
  var ap = sinTildes(j.apodo), no = sinTildes(j.nombre), i, r;
  for (i = 0; i < PROD.jugadores.length; i++) { r = PROD.jugadores[i]; if (ap && sinTildes(r.apodo) === ap) return r; }
  for (i = 0; i < PROD.jugadores.length; i++) { r = PROD.jugadores[i]; if (no && sinTildes(r.nombre) === no) return r; }
  return null;
}
function fotoSrc(j, tam) {
  if (!j) return '';
  if (j.foto) return j.foto;
  var id = j.fotoId;
  if (!id && TEST) { var r = jugadorReal(j); id = r && r.fotoId; }
  return id ? 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + tam : '';
}
function avatar(j, extra) {
  var c = 'av' + claseEq(j) + (extra ? ' ' + extra : ''), src = fotoSrc(j, 160);
  if (src) return '<img class="' + c + '" src="' + esc(src) + '" alt="">';
  return '<span class="' + c + '">' + esc(inicial(j)) + '</span>';
}
function inicial(j) {
  var n = String((j && j.nombre) || '?').trim();
  return n.charAt(0).toUpperCase();
}

/* Perfil precargado: el organizador cargó a los 12 de la gira con su handicap y
   su equipo. Hasta que el jugador lo reclama (en "Primera vez", con su matrícula
   y su PIN) tiene una matrícula provisoria "pre-…" y nadie puede entrar con él. */
function esPrecargado(j) { return !!j && /^pre-/.test(String(j.matricula || '')); }
var PERFILES_LIBRES = null;          // los precargados sin dueño, para la pantalla de alta
function traerPerfilesLibres() {
  if (PERFILES_LIBRES !== null || !API) return;
  PERFILES_LIBRES = [];
  pedir({ accion: 'estado' }).then(function (res) {
    PERFILES_LIBRES = (res && res.ok && res.estado ? res.estado.jugadores : []).filter(esPrecargado);
    if (!SES) pintar();
  }, function () { PERFILES_LIBRES = null; });
}

/* ============ tarjetas y cálculo ============ */
function hoyosDe(canchaId, mat) {
  if (!E) return [];
  for (var i = 0; i < E.tarjetas.length; i++)
    if (E.tarjetas[i].cancha === canchaId && String(E.tarjetas[i].matricula) === String(mat))
      return E.tarjetas[i].hoyos;
  return [];
}
function hcpJuego(j) { return Math.round(Number(j.handicap) || 0); }
function golpesHoyo(p, si) {
  if (p >= 0) return Math.floor(p / 18) + (si <= (p % 18) ? 1 : 0);
  var q = -p; return -(Math.floor(q / 18) + (si >= 19 - (q % 18) ? 1 : 0));
}
// Stableford individual: handicap de cancha del día al 100% (si no está cargado, el del perfil).
function calc(c, j) { return calcTarjeta(c, hoyosDe(c.id, j.matricula), Math.round(hcpCancha(c.id, j))); }
function calcTarjeta(c, arr, p) {
  arr = arr || [];
  var r = { thru: 0, bruto: 0, neto: 0, pts: 0, parJug: 0, birdies: 0, eagles: 0, hoyos: [] };
  for (var i = 0; i < 18; i++) {
    var par = Number(c.par[i]) || 4, si = Number(c.si[i]) || (i + 1);
    var rec = golpesHoyo(p, si), g = (arr[i] == null ? null : Number(arr[i]));
    var o = { i: i, par: par, si: si, rec: rec, g: g, neto: null, pts: 0 };
    if (g != null && !isNaN(g)) {
      r.thru++; r.bruto += g; r.parJug += par;
      o.neto = g - rec; r.neto += o.neto;
      o.pts = Math.max(0, 2 + par - o.neto); r.pts += o.pts;
      if (g <= par - 2) r.eagles++; else if (g === par - 1) r.birdies++;
    }
    r.hoyos.push(o);
  }
  r.vsPar = r.bruto - r.parJug; r.vsParNeto = r.neto - r.parJug;
  return r;
}
// El scramble cuenta solo para la Ryder: no entra en el individual.
function canchasIndividual() { return E.canchas.filter(function (c) { return c.formato !== 'scramble'; }); }
function acumulado(cid) {
  var cs = (cid === 'general') ? canchasIndividual() : E.canchas.filter(function (c) { return c.id === cid; });
  return E.jugadores.map(function (j, idx) {
    var a = { jug: j, orden: idx, thru: 0, bruto: 0, neto: 0, pts: 0, vsPar: 0, vsParNeto: 0, birdies: 0, eagles: 0, vueltas: 0 };
    cs.forEach(function (c) {
      var r = calc(c, j);
      if (r.thru > 0) a.vueltas++;
      a.thru += r.thru; a.bruto += r.bruto; a.neto += r.neto; a.pts += r.pts;
      a.vsPar += r.vsPar; a.vsParNeto += r.vsParNeto; a.birdies += r.birdies; a.eagles += r.eagles;
    });
    return a;
  });
}
function ordenar(lista) {
  var m = UI.metrica, l = lista.slice();
  l.sort(function (a, b) {
    if (a.thru === 0 && b.thru === 0) return a.orden - b.orden;
    if (a.thru === 0) return 1;
    if (b.thru === 0) return -1;
    if (m === 'stableford') { if (b.pts !== a.pts) return b.pts - a.pts; return b.thru - a.thru; }
    if (m === 'neto') { if (a.vsParNeto !== b.vsParNeto) return a.vsParNeto - b.vsParNeto; return b.thru - a.thru; }
    if (a.vsPar !== b.vsPar) return a.vsPar - b.vsPar; return b.thru - a.thru;
  });
  var pos = 0, prev = null, n = 0;
  l.forEach(function (x) {
    n++;
    var clave = x.thru === 0 ? 'sin' : (m === 'stableford' ? x.pts : (m === 'neto' ? x.vsParNeto : x.vsPar));
    if (clave !== prev) { pos = n; prev = clave; x.empate = false; } else x.empate = true;
    x.pos = x.thru === 0 ? null : pos;
  });
  for (var i = 0; i < l.length; i++) if (l[i].empate && l[i - 1]) l[i - 1].empate = true;
  return l;
}
function valorMetrica(a) {
  if (UI.metrica === 'stableford') return { b: a.pts, s: 'puntos' };
  // Medal play neto: manda el total de golpes netos; al lado, cómo va contra el par
  if (UI.metrica === 'neto') return { b: a.neto, s: signo(a.vsParNeto) + ' neto' };
  return { b: a.bruto, s: signo(a.vsPar) + ' bruto' };
}

/* ============ red ============ */
function pedir(cuerpo) {
  if (!API) return Promise.reject(new Error('sin_api'));
  var nro = ++PEDIDOS;
  /* Con señal floja (Acantilados, 27/11) un pedido podía quedar colgado para siempre:
     la app se trababa en "Sincronizando…" y no volvía a intentar. Ahora a los 40 s
     se corta, cuenta como sin conexión y el reloj lo reintenta (los golpes siguen en la cola). */
  var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var corte = null;
  var espera = new Promise(function (_, rechazar) {
    corte = setTimeout(function () { if (ctl) ctl.abort(); rechazar(new Error('sin_conexion')); }, 40000);
  });
  var ida = fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(cuerpo),
    signal: ctl ? ctl.signal : undefined
  }).then(function (r) { return r.text(); }, function () { throw new Error('sin_conexion'); });
  return Promise.race([ida, espera]).then(function (t) {
    clearTimeout(corte);
    var limpio = String(t || '').trim();
    if (limpio.charAt(0) === '{') { try { var obj = JSON.parse(limpio); if (obj && typeof obj === 'object') obj._nro = nro; return obj; } catch (e) {} }
    // Google devolvió una página en vez de datos: casi siempre es el login
    var err = new Error(/accounts\.google|ServiceLogin|iniciar sesión|sign in|autoriza/i.test(limpio)
      ? 'necesita_login' : 'respuesta_invalida');
    err.detalle = limpio.slice(0, 180);
    throw err;
  }, function () { clearTimeout(corte); throw new Error('sin_conexion'); });
}
function traerEstado() {
  if (TEST || !SES) return Promise.resolve();
  // Mientras este celular sube algo no se pide el estado: la planilla podría
  // contestar con lo de antes y tapar lo recién anotado (lo trae el reloj después).
  if (sincronizando || ESCRIBIENDO) return Promise.resolve();
  return pedir({ accion: 'estado', token: SES.token }).then(function (res) {
    if (res && res.ok) { adoptar(res.estado, res._nro); ultimoError = ''; autoLineasGira(); }
    else if (res && res.error === 'sesion_vencida') salir(true);
    return res;
  });
}
function adoptar(estado, nro) {
  if (!estado) return;
  if (nro) { if (nro < ULTIMO_ADOPTADO) return; ULTIMO_ADOPTADO = nro; }   // respuesta vieja: no pisa
  E = estado;
  E.canchas = ordenarCanchas(E.canchas);
  aplicarCola();
  guardarLS(LS.est, E);
  if (!UI.cancha || !cancha(UI.cancha)) UI.cancha = E.canchas[0] ? E.canchas[0].id : null;
}
/* Lo que está en la cola todavía no llegó a la planilla, pero en el celular ya
   está anotado. Cada vez que llega un estado del servidor se le vuelve a aplicar
   encima: si no, un estado que salió antes del toque (el del reloj de 20 s, o el
   de otro grupo de la cola) borraba de la pantalla golpes recién cargados, y el
   siguiente "+" se calculaba desde el número viejo. */
function aplicarCola() {
  if (!E || !COLA.length) return;
  E.tarjetas = E.tarjetas || [];
  E.tarjetasEquipo = E.tarjetasEquipo || [];
  COLA.forEach(function (x) {
    var k = Number(x.hoyo) - 1, t = null, i;
    if (!(k >= 0 && k < 18)) return;
    if (x.partido) {
      var lado = x.lado || (function () {           // versiones viejas de la cola no traen el lado
        var m = (E.partidos || []).filter(function (p) { return p.id === x.partido; })[0];
        return m && SES ? ladoDe(m, SES.matricula) : null;
      })();
      if (!lado) return;
      for (i = 0; i < E.tarjetasEquipo.length; i++)
        if (E.tarjetasEquipo[i].partido === x.partido && E.tarjetasEquipo[i].lado === lado) { t = E.tarjetasEquipo[i]; break; }
      if (!t) { t = { partido: x.partido, lado: lado, hoyos: new Array(18).fill(null), salidas: new Array(18).fill(null) }; E.tarjetasEquipo.push(t); }
      if (x.salida !== undefined) { if (!t.salidas) t.salidas = new Array(18).fill(null); t.salidas[k] = x.salida || null; }
    } else {
      for (i = 0; i < E.tarjetas.length; i++)
        if (E.tarjetas[i].cancha === x.cancha && String(E.tarjetas[i].matricula) === String(x.matricula)) { t = E.tarjetas[i]; break; }
      if (!t) { t = { cancha: x.cancha, matricula: String(x.matricula), hoyos: new Array(18).fill(null) }; E.tarjetas.push(t); }
    }
    t.hoyos[k] = x.golpes == null ? null : x.golpes;
  });
}
/* Rechazos que no se arreglan reintentando (el partido se rearmó, ya no es tu
   línea…). Antes quedaban en la cola para siempre y, como la subida se cortaba
   en el primer error, frenaban también todos los golpes que venían atrás. */
var RECHAZO_FIJO = { no_es_tu_linea: 1, partido_inexistente: 1, no_jugas_ese_partido: 1, faltan_datos: 1 };
var descartados = 0, motivoDescarte = '';
function sincronizar() {
  if (TEST || sincronizando || !navigator.onLine || !SES || !COLA.length) return Promise.resolve();
  sincronizando = true; pintar();
  var fallo = null;
  var lote = COLA.slice(0, 40);
  var grupos = {};
  lote.forEach(function (x) {
    var k = x.partido ? 'p:' + x.partido + '|' + (x.lado || '') : 'c:' + x.cancha + '|' + x.matricula;
    (grupos[k] = grupos[k] || []).push(x);
  });
  var cadena = Promise.resolve();
  Object.keys(grupos).forEach(function (k) {
    cadena = cadena.then(function () {
      var items = grupos[k];
      var cuerpo;
      if (k.charAt(0) === 'p') {
        var corteP = k.lastIndexOf('|');
        cuerpo = { accion: 'golpesEquipo', token: SES.token, partido: k.slice(2, corteP) };
        if (k.slice(corteP + 1)) cuerpo.lado = k.slice(corteP + 1);
      } else {
        var corte = k.lastIndexOf('|');
        cuerpo = { accion: 'golpes', token: SES.token,
                   cancha: k.slice(2, corte), matricula: k.slice(corte + 1) };
      }
      cuerpo.hoyos = items.map(function (x) {
        var o = { hoyo: x.hoyo, golpes: x.golpes };
        if (x.salida !== undefined) o.salida = x.salida;      // scramble: de quién fue la salida
        return o;
      });
      var sacar = function () {
        COLA = COLA.filter(function (x) { return items.indexOf(x) < 0; });
        guardarLS(LS.cola, COLA);
      };
      return pedir(cuerpo).then(function (res) {
        if (res && res.ok) { sacar(); adoptar(res.estado, res._nro); }
        else if (res && res.error === 'sesion_vencida') { throw new Error('sesion'); }
        else if (res && RECHAZO_FIJO[res.error]) {
          // la planilla no lo va a aceptar nunca: se descarta y se sigue con el resto
          sacar(); descartados += items.length; motivoDescarte = res.error; fallo = fallo || res.error;
        }
        else fallo = fallo || (res && res.error) || 'fallo';   // se reintenta, pero no frena a los demás
      }, function (e) {
        if (e && e.message === 'sin_conexion') throw e;   // sin red no tiene sentido seguir probando
        fallo = fallo || (e && e.message) || 'fallo';
      });
    });
  });
  return cadena.then(function () {
    sincronizando = false; ultimoError = fallo || ''; aplicarCola(); pintar();
    // si quedó algo que se puede reintentar, lo vuelve a intentar el reloj
    if (COLA.length && !fallo) return sincronizar();
  }, function (err) {
    if (err && err.message === 'sesion') { sincronizando = false; salir(true); return; }
    sincronizando = false;
    ultimoError = String(err && err.message || err);
    pintar();
  });
}
/* En el testeo la foto NO queda en los datos de prueba (se borran cada vez que se
   regenera el testeo): si estás con tu sesión, se sube de verdad al jugador real
   con el mismo apodo. Cualquiera puede cargar la foto de cualquiera. */
function fotoEnTest(c) {
  var y = (c.matricula && jugador(c.matricula)) || yo(), r = jugadorReal(y), quitar = !!c.quitar;
  if (quitar) { delete y.foto; y.fotoId = ''; } else y.foto = c.foto;
  guardarTest(); pintar();
  if (!r || !SES) {
    alert('Esta foto queda solo en este celular y se pierde al regenerar el testeo. ' +
      'Para que quede guardada, entrá con tu matrícula y el código del viaje.');
    return Promise.resolve({ ok: true });
  }
  return pedir({ accion: 'foto', token: SES.token, matricula: r.matricula, foto: c.foto, quitar: quitar })
    .then(function (res) {
      if (res && res.ok) {
        r.fotoId = res.fotoId || '';
        if (res.estado) { PROD = res.estado; PROD.canchas = ordenarCanchas(PROD.canchas); guardarLS(LS.est, PROD); }
        delete y.foto; guardarTest(); pintar();
      } else alert('La foto no se pudo guardar en la planilla (' + textoError((res && res.error) || 'fallo') +
        '). Por ahora quedó solo en este celular.');
      return res;
    }, function () { alert('Sin conexión: la foto quedó solo en este celular. Probá de nuevo con señal.'); });
}
/* Mientras estás en testeo, trae el estado real para mostrar las fotos que
   subieron los demás desde sus celulares. */
function refrescarProd() {
  if (!TEST || !SES || !navigator.onLine) return;
  pedir({ accion: 'estado', token: SES.token }).then(function (res) {
    if (res && res.ok && res.estado && TEST) {
      PROD = res.estado; PROD.canchas = ordenarCanchas(PROD.canchas); guardarLS(LS.est, PROD); pintar();
    }
  }, function () {});
}
function accionarTest(c) {
  if (c.accion === 'foto') return fotoEnTest(c);
  var op = { c: JSON.parse(JSON.stringify(c)), yo: UI.yoTest };
  delete op.c.token;
  mutarTest(op.c, op.yo);
  E.sello = new Date().toISOString();
  testCambio(op); pintar();
  return Promise.resolve({ ok: true });
}
/* Aplica una acción del testeo sobre E. La usan este dispositivo y, después,
   todos los demás cuando les llega el cambio: tiene que dar lo mismo en todos. */
function mutarTest(c, yoMat) {
  var y = jugador(yoMat) || {};
  if (c.accion === 'perfil') {
    ['nombre', 'apodo', 'club'].forEach(function (k) { if (c[k] !== undefined) y[k] = c[k]; });
    if (c.handicap !== undefined) y.handicap = Number(c.handicap) || 0;
    if (c.equipo) y.equipo = c.equipo;
    if (c.fotoId === '') { delete y.foto; y.fotoId = ''; }
  } else if (c.accion === 'cancha') {
    var cc = cancha(c.id);
    if (cc) {
      if (c.nombre) cc.nombre = c.nombre;
      if (c.confirmada !== undefined) cc.confirmada = c.confirmada;
      if (c.formato !== undefined) cc.formato = c.formato;
      if (c.par) cc.par = c.par;
      if (c.si) cc.si = c.si;
    }
  } else if (c.accion === 'equipos') {
    if (c.azul) E.equipos.azul.nombre = c.azul;
    if (c.rojo) E.equipos.rojo.nombre = c.rojo;
  } else if (c.accion === 'partidos') {
    E.partidos = (E.partidos || []).filter(function (m) { return m.cancha !== c.cancha; })
      .concat((c.lista || []).map(function (m, k) {
        return { id: c.cancha + '-' + (k + 1), cancha: c.cancha, formato: c.formato, usa: m.usa, eur: m.eur };
      }));
  } else if (c.accion === 'linea') {
    var idL = c.cancha + '-' + c.n, mL = null, cL = cancha(c.cancha);
    (E.partidos || []).forEach(function (m) {
      if (m.cancha !== c.cancha) return;
      if (m.id === idL) mL = m;
      else m[c.lado] = m[c.lado].filter(function (x) { return c.mats.indexOf(x) < 0; });
    });
    if (!mL) { mL = { id: idL, cancha: c.cancha, formato: cL && cL.formato, usa: [], eur: [] }; E.partidos.push(mL); }
    mL[c.lado] = c.mats.slice();
  } else if (c.accion === 'capitanes') {
    ['rojo', 'azul'].forEach(function (eq) { if (c[eq] !== undefined) { E.equipos[eq] = E.equipos[eq] || {}; E.equipos[eq].capitan = c[eq]; } });
  } else if (c.accion === 'equipoJugador') {
    var jE = jugador(c.matricula); if (jE) jE.equipo = c.equipo;
  } else if (c.accion === 'hcpEquipo') {
    (E.partidos || []).forEach(function (m) {
      if (m.id === c.partido) m[c.lado === 'usa' ? 'hcpUsa' : 'hcpEur'] = numeroHcp(c.hcp);
    });
  } else if (c.accion === 'borrar') { E.tarjetas = []; E.tarjetasEquipo = []; }
  else if (c.accion === 'hcpCancha') {
    E.hcpCancha = E.hcpCancha || {}; var hc = E.hcpCancha[c.cancha] = E.hcpCancha[c.cancha] || {};
    (c.lista || []).forEach(function (x) { var n = numeroHcp(x.hcp); if (n == null) delete hc[x.matricula]; else hc[x.matricula] = n; });
  }
  else if (c.accion === 'reiniciar') {
    var toca = function (cid) { return c.cancha === 'todo' || cid === c.cancha; };
    var deCancha = {};
    (E.partidos || []).forEach(function (m) { if (toca(m.cancha)) deCancha[m.id] = 1; });
    E.tarjetas = (E.tarjetas || []).filter(function (t) { return !toca(t.cancha); });
    E.tarjetasEquipo = (E.tarjetasEquipo || []).filter(function (t) { return !deCancha[t.partido]; });
    if (c.lineas) E.partidos = (E.partidos || []).filter(function (m) { return !toca(m.cancha); });
  }
}
function accionar(cuerpo) {
  if (TEST) return accionarTest(cuerpo);
  cuerpo.token = SES && SES.token;
  ESCRIBIENDO++;
  return pedir(cuerpo).then(function (res) {
    ESCRIBIENDO--;
    if (res && res.ok) { adoptar(res.estado, res._nro); ultimoError = ''; }
    else ultimoError = (res && res.error) || 'fallo';
    pintar();
    return res;
  }, function (e) { ESCRIBIENDO--; ultimoError = 'sin_conexion'; pintar(); throw e; });
}
/* Los golpes que no subieron NUNCA se borran al salir (Andres, 26/11: cerró sesión
   para registrar a otro jugador y perdió lo anotado). Cualquiera puede anotar
   cualquier línea, así que suben con la sesión que entre después. Antes de cerrar
   a mano se intenta subirlos. */
function salir(vencida) {
  var cerrar = function () {
    SES = null; UI.tab = 'posiciones';
    try { localStorage.removeItem(LS.ses); } catch (e) {}
    pintar();
  };
  if (!vencida && SES && COLA.length && navigator.onLine && !sincronizando) sincronizar().then(cerrar, cerrar);
  else cerrar();
}

/* ============ instalación en el celular ============ */
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault(); promptInstalar = e; refrescarInstalar();
});
window.addEventListener('appinstalled', function () { promptInstalar = null; refrescarInstalar(); });
function yaInstalada() {
  try { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; }
  catch (e) { return false; }
}
function esIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream; }
function bloqueInstalar() {
  if (yaInstalada()) return '';
  if (promptInstalar) return '<div class="instalar" id="bloque-instalar">' +
    '<span>📲 Tenela como app en el celular</span>' +
    '<button class="btn pri" data-acc="instalar">Instalar</button></div>';
  if (esIOS()) return '<div class="instalar" id="bloque-instalar"><span>📲 Para tenerla como app: tocá ' +
    '<b>Compartir</b> abajo y después <b>Agregar a pantalla de inicio</b>.</span></div>';
  return '<div class="instalar" id="bloque-instalar"><span>📲 Para tenerla como app: menú del navegador ' +
    '(⋮ o ⋯) → <b>Instalar aplicación</b> o <b>Agregar a pantalla de inicio</b>.</span></div>';
}
function refrescarInstalar() {
  var n = document.getElementById('bloque-instalar');
  if (n) n.outerHTML = bloqueInstalar();   // se cambia solo ese bloque para no borrar lo que estés tipeando
}

/* ============ avisos push (birdies, águilas…) ============
   Web Push estándar. La clave pública la da el backend (pushClave) y la
   suscripción de cada celular queda en la pestaña Suscripciones. En iPhone
   solo anda con la app agregada a la pantalla de inicio (iOS 16.4 o más). */
var AVISO = { est: 'cargando', ocupado: false, msj: '' };
function soportaPush() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
function b64aBytes(t) {
  t = String(t).replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  var raw = atob(t), out = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function mismaClave(sub, clave) {
  try {
    var a = new Uint8Array(sub.options.applicationServerKey), b = b64aBytes(clave);
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  } catch (e) { return true; }      // si el navegador no lo informa, se asume que sí
}
function nombreDispositivo() {
  var u = navigator.userAgent;
  return (/iphone|ipad/i.test(u) ? 'iPhone' : /android/i.test(u) ? 'Android' : 'Compu') + (yaInstalada() ? ' · app' : ' · navegador');
}
function claveAvisos() {
  var guardada = leerLS('gtm-push-clave', null);
  if (guardada) return Promise.resolve(guardada);
  return pedir({ accion: 'pushClave' }).then(function (r) {
    if (!r || !r.ok || !r.clave) throw new Error((r && r.error) || 'sin_clave');
    guardarLS('gtm-push-clave', r.clave);
    return r.clave;
  });
}
var avisosAnotados = false;
function revisarAvisos() {
  if (!soportaPush()) { AVISO.est = (esIOS() && !yaInstalada()) ? 'ios-instalar' : 'nosoporta'; refrescarAvisos(); return; }
  if (Notification.permission === 'denied') { AVISO.est = 'bloqueado'; refrescarAvisos(); return; }
  navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
    AVISO.est = (sub && Notification.permission === 'granted') ? 'activo' : 'inactivo';
    refrescarAvisos();
    // Una vez por arranque se le recuerda al backend este celular (por si se borró la fila).
    if (sub && SES && !TEST && !avisosAnotados) {
      avisosAnotados = true;
      pedir({ accion: 'pushAlta', token: SES.token, endpoint: sub.endpoint, dispositivo: nombreDispositivo() }).catch(function () {});
    }
  }, function () { AVISO.est = 'inactivo'; refrescarAvisos(); });
}
function activarAvisos() {
  if (TEST) { alert('En modo testeo no se activan los avisos.'); return; }
  if (!soportaPush()) { revisarAvisos(); return; }
  AVISO.ocupado = true; AVISO.msj = ''; refrescarAvisos();
  // El permiso se pide primero y en el mismo toque: iPhone lo exige.
  Notification.requestPermission().then(function (perm) {
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'bloqueado' : 'sin_permiso');
    return Promise.all([claveAvisos(), navigator.serviceWorker.ready]);
  }).then(function (x) {
    var clave = x[0], reg = x[1];
    return reg.pushManager.getSubscription().then(function (vieja) {
      if (vieja && mismaClave(vieja, clave)) return vieja;
      return (vieja ? vieja.unsubscribe() : Promise.resolve()).then(function () {
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aBytes(clave) });
      });
    });
  }).then(function (sub) {
    return pedir({ accion: 'pushAlta', token: SES.token, endpoint: sub.endpoint, dispositivo: nombreDispositivo() });
  }).then(function (r) {
    if (!r || !r.ok) throw new Error((r && r.error) || 'fallo');
    avisosAnotados = true;
    AVISO.ocupado = false; AVISO.est = 'activo'; AVISO.msj = '✅ Listo. Tocá “Probar” para ver cómo llega.';
    refrescarAvisos();
  }).catch(function (e) {
    AVISO.ocupado = false;
    var m = String(e && e.message || e);
    if (m === 'bloqueado') AVISO.est = 'bloqueado';
    AVISO.msj = m === 'sin_permiso' ? 'No diste permiso. Volvé a tocar “Activar” y elegí Permitir.'
              : m === 'bloqueado' ? '' : 'No se pudo activar (' + m + '). Probá de nuevo con señal.';
    refrescarAvisos();
  });
}
function desactivarAvisos() {
  AVISO.ocupado = true; refrescarAvisos();
  navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
    if (!sub) return;
    var ep = sub.endpoint;
    return sub.unsubscribe().then(function () {
      return pedir({ accion: 'pushBaja', token: SES.token, endpoint: ep }).catch(function () {});
    });
  }).then(function () {
    AVISO.ocupado = false; AVISO.est = 'inactivo'; AVISO.msj = 'Avisos apagados en este celular.'; refrescarAvisos();
  }, function () { AVISO.ocupado = false; refrescarAvisos(); });
}
function probarAvisos() {
  AVISO.ocupado = true; AVISO.msj = ''; refrescarAvisos();
  navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
    if (!sub) throw new Error('sin_suscripcion');
    return pedir({ accion: 'pushPrueba', token: SES.token, endpoint: sub.endpoint });
  }).then(function (r) {
    AVISO.ocupado = false;
    AVISO.msj = r && r.ok ? 'Enviado. En unos segundos te tiene que llegar el aviso.'
      : 'El servidor no pudo mandarlo (' + ((r && (r.detalle || r.error)) || 'fallo') + ').';
    refrescarAvisos();
  }).catch(function (e) {
    AVISO.ocupado = false; AVISO.msj = 'No se pudo probar (' + String(e && e.message || e) + ').'; refrescarAvisos();
  });
}
/* Tarjeta del perfil. */
function bloqueAvisos() {
  var st = AVISO.est, h = '<section class="card" id="card-avisos"><div class="sec-tit"><h2>🐦 Avisos de birdies</h2></div><div class="avisos">';
  if (st === 'activo') h += '<p>✅ Activados en este celular. Te llega un aviso cada vez que alguien hace ' +
    '🐦 birdie, 🦅 águila, 🕊️ albatros o ⛳ hoyo en uno.</p>' +
    '<div class="acc"><button class="btn pri" data-acc="avisos-probar"' + (AVISO.ocupado ? ' disabled' : '') + '>Probar</button>' +
    '<button class="btn fin" data-acc="avisos-apagar"' + (AVISO.ocupado ? ' disabled' : '') + '>Apagar</button></div>';
  else if (st === 'ios-instalar') h += '<p>En iPhone los avisos solo llegan con la app en la pantalla de inicio: tocá ' +
    '<b>Compartir</b> → <b>Agregar a pantalla de inicio</b>, abrila desde ese ícono y volvé acá.</p>';
  else if (st === 'nosoporta') h += '<p>Este navegador no recibe avisos. En Android usá Chrome; en iPhone, la app agregada a la pantalla de inicio (iOS 16.4 o más).</p>';
  else if (st === 'bloqueado') h += '<p>Las notificaciones de la app están bloqueadas. Activalas en los ajustes del celular ' +
    '(Notificaciones → Ryder MDQ) y volvé a abrir la app.</p>';
  else if (st === 'cargando') h += '<p>Revisando…</p>';
  else h += '<p>Enterate al toque cuando alguien hace 🐦 birdie o 🦅 águila.</p>' +
    '<div class="acc"><button class="btn pri" data-acc="avisos-activar"' + (AVISO.ocupado ? ' disabled' : '') + '>' +
    (AVISO.ocupado ? 'Activando…' : '🔔 Activar avisos') + '</button></div>';
  if (AVISO.msj) h += '<p class="avisos-msj">' + esc(AVISO.msj) + '</p>';
  return h + '</div></section>';
}
/* Recordatorio arriba de las otras pantallas, hasta que se activen o se descarte. */
function bannerAvisos() {
  if (TEST || UI.avisosNo || (AVISO.est !== 'inactivo' && AVISO.est !== 'ios-instalar')) return '<div id="bloque-avisos"></div>';
  return '<div class="instalar" id="bloque-avisos"><span>🐦 ¿Querés enterarte de cada birdie y águila?</span>' +
    '<span class="acc-mini">' +
    (AVISO.est === 'inactivo' ? '<button class="btn pri" data-acc="avisos-activar"' + (AVISO.ocupado ? ' disabled' : '') + '>Activar</button>'
                              : '<button class="btn pri" data-acc="ver-perfil">Cómo</button>') +
    '<button class="btn fin" data-acc="avisos-no" aria-label="No mostrar más">✕</button></span></div>';
}
function refrescarAvisos() {
  var c = document.getElementById('card-avisos'), b = document.getElementById('bloque-avisos');
  if (c) c.outerHTML = bloqueAvisos();
  if (b) b.outerHTML = bannerAvisos();
}

/* ============ pantalla de ingreso ============ */
/* Para entrar alcanza con la matrícula y un PIN de cuatro números.
   Nada de claves compartidas: cada uno elige el suyo la primera vez. */
var PIN_LARGO = 4;
function esPin(v) { return new RegExp('^\\d{' + PIN_LARGO + '}$').test(String(v || '').trim()); }
function campoPin(id, etiqueta, nuevo) {
  return '<div class="campo"><label for="' + id + '">' + esc(etiqueta) + '</label>' +
    '<input id="' + id + '" type="password" inputmode="numeric" autocomplete="' +
    (nuevo ? 'new-password' : 'current-password') + '" maxlength="' + PIN_LARGO + '" ' +
    'placeholder="' + PIN_LARGO + ' números"></div>';
}

/* Ingreso (Andres, 20/11): matrícula + el código del viaje, igual para todos. La matrícula
   te vincula con tu jugador. Si es la primera vez y tu perfil está precargado, elegís cuál sos. */
function vistaIngreso() {
  var alta = UI.ingreso === 'alta';
  var h = '<div class="pantalla">' +
    '<div class="marca-app"><img class="escudo-grande" src="escudo.png" alt="Ryder MDQ">' +
    '<p>Mar del Plata · Ryder MDQ 2026</p></div>';
  if (!API) h += '<div class="error">La app todavía no está conectada a la planilla. ' +
    'Falta pegar la URL del Apps Script en <b>config.js</b>.</div>';
  h += bloqueInstalar();
  h += '<section class="card"><div class="form">' +
    (ultimoError ? '<div class="error">' + esc(textoError(ultimoError)) + '</div>' : '') +
    '<div class="campo"><label for="i-mat">Matrícula</label>' +
    '<input id="i-mat" type="text" inputmode="numeric" autocomplete="username" placeholder="tu número de matrícula" value="' + esc(UI.matIngreso || '') + '"></div>' +
    '<div class="campo"><label for="i-pass">Código del viaje</label>' +
    '<input id="i-pass" type="text" autocapitalize="characters" autocomplete="current-password" placeholder="el mismo para todos" value="' + esc(UI.claveIngreso || '') + '"></div>';
  if (alta) traerPerfilesLibres();
  var libres = alta ? (PERFILES_LIBRES || []) : [];
  var elegido = libres.filter(function (j) { return j.matricula === UI.perfilAlta; })[0] || null;
  if (alta) {
    h += '<div class="campo"><label>Primera vez con esta matrícula: ¿quién sos?</label><div class="perfiles-alta">' +
      libres.map(function (j) {
        return '<button type="button" data-acc="perfil-alta" data-v="' + esc(j.matricula) + '" aria-pressed="' +
          (elegido === j) + '"><b class="' + claseTxt(j).trim() + '">' + esc(j.apodo || nombreCorto(j.nombre)) + '</b>' +
          '<i>' + esc(j.nombre) + ' · hcp ' + esc(j.handicap) + '</i></button>';
      }).join('') +
      '<button type="button" data-acc="perfil-alta" data-v="" aria-pressed="' + (!elegido) + '"><b>No estoy en la lista</b>' +
      '<i>cargo mis datos a mano</i></button></div></div>';
    if (!elegido) h += '<div class="campo"><label for="i-nom">Nombre y apellido</label>' +
      '<input id="i-nom" type="text" autocomplete="name"></div>' +
      '<div class="campo"><label for="i-hcp">Handicap</label>' +
      '<input id="i-hcp" type="text" inputmode="decimal" placeholder="ej: 14,3"></div>';
  }
  h += '<button class="btn pri" data-acc="' + (alta ? 'registrar' : 'entrar') + '">Entrar</button>' +
    (alta ? '<button class="btn fin" data-acc="modo" data-v="entrar">← Otra matrícula</button>' : '') +
    nota('<div class="candado"><span>📱</span><span>Entrás con tu matrícula y el código del viaje. Se guarda la sesión en este celular: entrás una vez y listo.</span></div>') +
    '<button class="btn fin" data-acc="probar">Probar la conexión con la planilla</button>' +
    '</div></section>' +
    '</div>';
  return h;
}
function vistaOlvide() {
  var paso2 = !!UI.olvideMat;
  var h = '<div class="pantalla">' +
    '<div class="marca-app"><div><h1>Contraseña nueva</h1>' +
    '<p>' + (paso2 ? 'Paso 2 de 2' : 'Paso 1 de 2') + '</p></div></div>' +
    '<section class="card"><div class="form">' +
    (ultimoError ? '<div class="error">' + esc(textoError(ultimoError)) + '</div>' : '') +
    (UI.olvideOk ? '<div class="ok-msg">Listo. Le mandamos el código a ' + esc(UI.olvideOk) +
      '. Pedíselo y ponelo acá abajo — vence en 30 minutos.</div>' : '');
  if (!paso2) {
    h += '<div class="campo"><label for="o-mat">Tu matrícula</label>' +
      '<input id="o-mat" type="text" inputmode="numeric" placeholder="la que usás para entrar"></div>' +
      '<button class="btn pri" data-acc="olvide-pedir">Pedir un código</button>' +
      nota('<div class="candado"><span>✉️</span><span>El código le llega al organizador, por mail y dentro de la app. Él te lo pasa.</span></div>');
  } else {
    h += '<div class="campo"><label>Matrícula</label>' +
      '<input type="text" value="' + esc(UI.olvideMat) + '" disabled></div>' +
      '<div class="campo"><label for="o-cod">Código de 6 números</label>' +
      '<input id="o-cod" type="text" inputmode="numeric" maxlength="6" placeholder="el que te pasó el organizador"></div>' +
      campoPin('o-pass', 'PIN nuevo', true) +
      '<button class="btn pri" data-acc="olvide-aplicar">Cambiar la contraseña y entrar</button>' +
      '<button class="btn fin" data-acc="olvide-otro">Pedir otro código</button>';
  }
  return h + '<button class="btn fin" data-acc="modo" data-v="entrar">← Volver</button>' +
    '</div></section></div>';
}

/* El backend manda el motivo real en 'detalle' cuando algo se rompe adentro.
   Sin eso, todo queda en "algo falló" y no hay por dónde agarrarlo. */
/* Versión corta, para meter en una frase: el cartel de "está sólo en el celular"
   ya explica qué hacer, no hace falta repetir el instructivo entero. */
function motivoCorto(res) {
  var e = (res && res.error) || 'fallo';
  var c = { error_servidor: 'el Apps Script se cortó', sesion_vencida: 'se venció la sesión',
            sin_conexion: 'no hay conexión', necesita_login: 'el Apps Script pide iniciar sesión',
            falta_migrar: 'falta una migración en el Apps Script',
            respuesta_invalida: 'el Apps Script contestó algo raro' };
  var t = c[e] || textoError(e);
  return t + (res && res.detalle ? ' — ' + res.detalle : '') + '.';
}
function mensajeError(res, porDefecto) {
  var e = (res && res.error) || porDefecto || 'fallo';
  var t = textoError(e);
  if (res && res.detalle) t += '\n\n(' + res.detalle + ')';
  return t;
}
function textoError(e) {
  var t = {
    error_servidor: 'El Apps Script se cortó en el medio. El motivo va entre paréntesis; si no alcanza, ' +
      'miralo en el editor de Apps Script, en Ejecuciones.',
    jugadores_invalidos: 'La partida rápida es de 2 a 4 jugadores.',
    partida_inexistente: 'No se encontró esa partida en la planilla.',
    no_registrado: 'Esa matrícula todavía no está vinculada a ningún jugador.',
    clave_incorrecta: 'El código del viaje no es ese. Es el mismo para todos: pedíselo al organizador.',
    falta_clave: 'Falta el código del viaje.',
    falta_clave_viaje: 'Falta cargar el código del viaje en la planilla (Config → claveViaje).',
    password_incorrecta: 'La contraseña no coincide.',
    ya_registrado: 'Esa matrícula ya está vinculada a un jugador. Tocá «Otra matrícula» y entrá de nuevo.',
    perfil_tomado: 'Ese perfil ya lo reclamó otro. Si sos vos, entrá con tu matrícula; si no, avisale al organizador.',
    no_es_tu_linea: 'Esa tarjeta no es de nadie que juegue un partido en esta cancha.',
    pin_invalido: 'El PIN son 4 números.',
    password_corta: 'El PIN son 4 números.',
    falta_matricula: 'Falta la matrícula.',
    sesion_vencida: 'Se venció la sesión. Volvé a entrar.',
    solo_admin: 'Eso lo cambia solo el organizador.',
    solo_capitanes: 'Eso lo arma el capitán de cada equipo (o el organizador).',
    sin_conexion: 'No se pudo hablar con la planilla. Puede ser que no tengas señal, o que la implementación del Apps Script no esté publicada para "Cualquier usuario".',
    necesita_login: 'El Apps Script está pidiendo iniciar sesión con Google. Hay que volver a implementarlo con «Ejecutar como: Yo» y «Quién tiene acceso: Cualquier usuario».',
    respuesta_invalida: 'El backend contestó algo que no es un dato válido. Suele ser un error dentro del script: revisá Ejecuciones en el editor de Apps Script.',
    sin_api: 'La app no está conectada a la planilla todavía.',
    codigo_invalido: 'Ese código no coincide. Fijate que sea el último que te pasaron.',
    codigo_vencido: 'El código venció. Pedí uno nuevo.',
    falta_migrar: 'Falta una migración en el Apps Script: pegá el Codigo.gs nuevo y corré migrarRapidas().'
  };
  return t[e] || ('Algo falló: ' + e);
}

/* ============ partida rápida ============ */
var PAR72 = [4,4,3,5,4,4,3,4,5,4,3,5,4,4,3,4,5,4];
var SI_STD = [5,3,17,11,1,9,15,7,13,6,12,4,10,2,18,8,14,16];
/* La gira: viernes 27 Acantilados, sábado 28 Miramar (mañana) y Marayui (tarde),
   domingo 29 La Catedral. En la app no se habla de "Día 1/2/3": cada jornada
   se nombra por su cancha, y la fecha va de dato. */
// Cambio del 18/11: Acantilados al viernes y Miramar al sábado a la mañana, los dos four-ball (Andres, 18/11 noche).
var ORDEN_GIRA = ['acantilados', 'miramar', 'marayui', 'catedral'];
var FORMATO_GIRA = { acantilados: 'fourball', miramar: 'fourball', marayui: 'scramble', catedral: 'singles' };
var FECHA_CANCHA = { acantilados: 'vie 27 nov · 13:20', miramar: 'sáb 28 nov · 9:00', marayui: 'sáb 28 nov · tarde', catedral: 'dom 29 nov' };
var FECHAS = { 1: 'vie 27 nov', 2: 'sáb 28 nov', 3: 'dom 29 nov' };
function fechaCancha(c) { return (c && (FECHA_CANCHA[c.id] || FECHAS[c.dia])) || ''; }
function ordenarCanchas(lista) {
  var pos = function (c) { var k = ORDEN_GIRA.indexOf(c.id); return k < 0 ? 99 : k; };
  return (lista || []).map(function (c, k) { return { c: c, k: k }; }).sort(function (a, b) {
    return pos(a.c) - pos(b.c) || (Number(a.c.dia) || 0) - (Number(b.c.dia) || 0) || a.k - b.k;
  }).map(function (x) { return x.c; });
}

/* Tarjetas oficiales de las canchas del torneo. El organizador las carga de un
   toque desde la pestaña Canchas; en Acantilados se juegan tres nueves (Merlo,
   Medio y Laguna) combinados de a dos, así que hay una tarjeta por combinación. */
var TARJETAS_OFICIALES = {
  acantilados: [
    { etiqueta: 'Azul', detalle: 'Merlo + Medio', nombre: 'Acantilados Golf · Azul',
      par: [4,4,5,4,3,5,3,4,4, 5,3,4,4,4,5,3,4,4],
      si:  [3,9,7,1,17,5,15,13,11, 12,16,10,14,4,2,18,8,6] },
    { etiqueta: 'Colorada', detalle: 'Merlo + Laguna', nombre: 'Acantilados Golf · Colorada',
      par: [4,4,5,4,3,5,3,4,4, 4,5,4,4,5,3,4,3,4],
      si:  [3,9,7,1,17,5,15,13,11, 4,6,2,14,8,16,12,18,10] },
    { etiqueta: 'Amarilla', detalle: 'Medio + Laguna', nombre: 'Acantilados Golf · Amarilla',
      par: [5,3,4,4,4,5,3,4,4, 4,5,4,4,5,3,4,3,4],
      si:  [11,15,9,13,3,1,17,7,5, 4,6,2,14,8,16,12,18,10] }
  ],
  // Marayui: tees azules, par 72. En la gira se juegan los hoyos 1 al 9 (scramble).
  marayui: [
    { etiqueta: 'Tarjeta oficial', detalle: 'azules · par 72', nombre: 'Marayui Golf',
      par: [4,4,4,3,4,4,5,3,5, 4,4,4,3,4,4,5,3,5],
      si:  [7,9,11,15,5,13,3,17,1, 6,12,10,18,2,14,8,16,4] }
  ],
  miramar: [
    { etiqueta: 'Tarjeta oficial', detalle: 'par 72', nombre: 'Miramar Links',
      par: [4,3,4,4,5,5,3,4,4, 5,4,3,4,4,5,3,4,4],
      si:  [1,13,17,11,7,9,15,3,5, 18,10,14,12,6,2,16,8,4] }
  ]
};
function mismaTarjeta(c, t) {
  for (var i = 0; i < 18; i++) {
    if (Number(c.par[i]) !== t.par[i] || Number(c.si[i]) !== t.si[i]) return false;
  }
  return true;
}

var CANCHAS_PR = [
  // De la tarjeta del club. El id queda como estaba para no romper las partidas
  // ya guardadas en los celulares; lo que cambia es el nombre y el índice.
  { id: 'jockey-roja', nombre: 'Jockey Club Colorada',
    par: [4,4,3,5,4,4,4,3,4, 5,5,3,4,4,5,4,3,4],
    si:  [5,11,17,9,13,7,1,15,3, 4,12,18,2,6,10,8,16,14] },
  // De la tarjeta del club. Donde figura "4/5" el par de hombres es el primero;
  // lo mismo con los índices tipo "5/3". Los totales impresos (38 / 34 / 72)
  // confirman la lectura.
  { id: 'jockey-azul', nombre: 'Jockey Club Azul',
    par: [5,5,4,4,3,4,4,5,4, 5,3,4,4,3,4,3,4,4],
    si:  [5,1,9,3,15,17,13,7,11, 4,14,16,8,18,12,10,2,6] },
  { id: 'newman',      nombre: 'Club Newman',
    // El hoyo 4 hoy se juega par 4 (antes figuraba 5); el índice no cambió.
    par: [4,4,4,4,3,4,5,3,5, 4,4,4,5,3,4,3,5,4],
    si:  [15,11,9,7,17,1,5,13,3, 6,12,2,10,14,16,18,4,8] },
  // De la foto de la tarjeta. Verificada contra sus propios totales: par
  // 36+36=72 y yardas del azul 3264+3374=6638, los tres impresos en la tarjeta.
  // Falta ponerle el nombre del club.
  { id: 'nueva',       nombre: 'Cancha nueva',
    par: [4,3,5,4,5,3,4,4,4, 4,4,5,3,4,4,5,3,4],
    si:  [7,17,1,3,11,13,9,5,15, 16,14,12,8,6,2,10,18,4] },
  { id: 'lagos',       nombre: 'Lagos de Palermo',
    par: [4,4,4,4,3,5,3,4,4, 3,5,4,3,5,4,5,4,4],
    si:  [9,7,13,3,11,1,17,15,5, 16,14,6,18,2,8,12,4,10] }
];
function canchaPR(id) {
  for (var i = 0; i < CANCHAS_PR.length; i++) if (CANCHAS_PR[i].id === id) return CANCHAS_PR[i];
  return CANCHAS_PR[0];
}
/* Dos partidas guardadas por separado: la rápida de siempre y la de modo Ryder.
   PR apunta a la que está en pantalla. */
var PR_N = leerLS('gtm-pr', null), PR_R = leerLS('gtm-pr-ryder', null);
var PR = PR_N;                       // partida en curso
function guardarPR() {
  if (!PR) return;
  if (PR.ryder) { PR_R = PR; guardarLS('gtm-pr-ryder', PR); }
  else { PR_N = PR; guardarLS('gtm-pr', PR); }
}

function prNueva() {
  return { id: null, cancha: 'jockey-roja', hoyo: 0, guardado: null, segunda: true, destacados: [],
    vista: 'hoyo', vistaTc: 'bruto', anoto: null, pct: ALLOWANCE, motivoLocal: '',
    jugadores: [{ nombre: 'Jugador 1', hcp: 18, hoyos: nulos() },
                { nombre: 'Jugador 2', hcp: 18, hoyos: nulos() }] };
}
function nulos() { return [null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null]; }

/* --- cálculo ---
   Los golpes se reparten UNA sola vez para todo el grupo: el de menor handicap
   juega scratch y los demás reciben la diferencia en los hoyos de menor índice.
   Sobre esos netos salen todas las alternativas a la vez, así todas se comparan
   con la misma vara. */
/* Handicap escrito a mano. Acá se usa coma decimal, y Number('14,5') es NaN:
   con un  || 0  detrás, ese handicap se volvía 0 en silencio y el reparto de
   golpes quedaba al revés. Se acepta coma y punto, y lo que no se entiende
   devuelve null en vez de cero. */
function numeroHcp(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  var t = String(v == null ? '' : v).trim().replace(',', '.');
  if (!t) return null;
  var n = parseFloat(t);
  return isFinite(n) ? n : null;
}
/* Handicap de juego para el match: se toma un porcentaje del handicap y RECIÉN
   AHÍ se sacan las diferencias contra el más bajo. Es el orden que corresponde:
   primero la reducción de cada uno, después el reparto. La casa juega al 85%. */
var ALLOWANCE = 0.85;
var ALLOWANCES = [[1, '100%'], [0.9, '90%'], [0.85, '85%'], [0.75, '75%']];
function prPct() {
  var v = PR && Number(PR.pct);
  return isFinite(v) && v > 0 ? v : ALLOWANCE;
}
function hcpDeJuego(bruto, pct) {
  var n = numeroHcp(bruto);
  return Math.round((n == null ? 0 : n) * pct);
}
function hcpPR(j) { return hcpDeJuego(j && j.hcp, prPct()); }
/* Partida: el handicap que se anota es el de la tarjeta del día (por tee y slope). Golpes
   (regla WHS, Andres 20/11): el más bajo de los que se comparan juega en 0 y los demás
   reciben el % elegido (85% por defecto) de la diferencia, redondeado. */
function hcpCrudoPR(j) { var n = numeroHcp(j && j.hcp); return n == null ? 0 : n; }
function golpesPR(k, ks) {
  var b = Math.min.apply(null, ks.map(function (x) { return hcpCrudoPR(PR.jugadores[x]); }));
  return Math.round(prPct() * (hcpCrudoPR(PR.jugadores[k]) - b) + 1e-9);
}
function todosPR() { return PR.jugadores.map(function (j, k) { return k; }); }

// Si todos tienen el mismo handicap no hay golpes de diferencia: el neto es el bruto.
function prTodosIgual() {
  if (PR.jugadores.length < 2) return false;
  var hs = PR.jugadores.map(hcpCrudoPR);
  return Math.max.apply(null, hs) === Math.min.apply(null, hs);
}
function prBase() {
  return Math.min.apply(null, PR.jugadores.map(hcpPR));
}
function prRecibe(k, hoyo) {                 // golpes que recibe un jugador en un hoyo
  var c = canchaPR(PR.cancha);
  return golpesDif(golpesPR(k, todosPR()), Number(c.si[hoyo]) || (hoyo + 1));
}
function prNetos(hoyo) {
  return PR.jugadores.map(function (j, k) {
    var g = j.hoyos[hoyo];
    return g == null ? null : g - prRecibe(k, hoyo);
  });
}
function prTabla() {                         // los netos de los 18 hoyos
  var t = [], i;
  for (i = 0; i < 18; i++) t.push(prNetos(i));
  return t;
}

// Sindicato: 6 puntos por hoyo entre tres. 4-2-0 · 4-1-1 · 3-3-0 · 2-2-2
function puntosSindicato(netos) {
  if (netos.some(function (n) { return n == null; })) return [0, 0, 0];
  var orden = netos.slice().sort(function (a, b) { return a - b; });
  var pts = [0, 0, 0];
  if (orden[0] === orden[1] && orden[1] === orden[2]) return [2, 2, 2];
  netos.forEach(function (n, i) {
    if (orden[0] === orden[1]) {                       // dos comparten el mejor neto
      pts[i] = n === orden[0] ? 3 : 0;
    } else if (orden[1] === orden[2]) {                // uno solo arriba, dos empatados abajo
      pts[i] = n === orden[0] ? 4 : 1;
    } else {                                           // los tres distintos
      pts[i] = n === orden[0] ? 4 : (n === orden[1] ? 2 : 0);
    }
  });
  return pts;
}

// Todas las formas de partir el grupo en dos bandos
function prParejas(n) {
  if (n === 2) return [{ a: [0], b: [1] }];
  if (n === 3) return [{ a: [0], b: [1] }, { a: [0], b: [2] }, { a: [1], b: [2] }];
  return [{ a: [0, 1], b: [2, 3] }, { a: [0, 2], b: [1, 3] }, { a: [0, 3], b: [1, 2] }];
}
// Todos los tríos posibles para el sindicato
function prTrios(n) {
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];
  return [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
}

/* Destacados: el que anota elige qué match y qué sindicatos le importan y
   quedan en azul en todas las pantallas, hoyo tras hoyo. La clave sale de la
   composición, así que si cambia el grupo los destacados viejos simplemente
   dejan de coincidir. */
function claveMatch(m) { return 'm' + m.ladoA.join('') + '-' + m.ladoB.join(''); }
function claveSind(s) { return 's' + s.trio.join(''); }
function esDestacado(k) { return !!PR.destacados && PR.destacados.indexOf(k) >= 0; }
function marcaDestacado(k) {
  return (esDestacado(k) ? ' destacado" aria-pressed="true' : '" aria-pressed="false') +
    '" data-acc="pr-destacar" data-v="' + k + '';
}

/* Con algo elegido se muestran solo esos; "Ver todos" los trae de vuelta a
   todos, con los elegidos igual en azul. */
function prElegidos(lista, clave) {
  if (PR.verTodos) return lista;
  var sel = lista.filter(function (x) { return esDestacado(clave(x)); });
  return sel.length ? sel : lista;
}
function prHayElegidos(r) {
  return r.matches.some(function (m) { return esDestacado(claveMatch(m)); }) ||
         r.sindicatos.some(function (x) { return esDestacado(claveSind(x)); });
}
function botonVerTodos(r) {
  if (!prHayElegidos(r)) return '';
  return '<button type="button" class="btn-ver" data-acc="pr-ver-todos">' +
    (PR.verTodos ? 'Ver solo los elegidos' : 'Ver todos') + '</button>';
}

function prNombresLado(lado) {
  return lado.map(function (k) { return nombreCorto(PR.jugadores[k].nombre); }).join(' y ');
}

/* Match de un bando contra otro, con los netos ya calculados.
   Gana el hoyo la mejor bola de cada lado. Si las mejores empatan y el
   desempate está activado, decide la segunda bola. */
function prMatch(ladoA, ladoB, tabla, segunda) {
  var hoyos = [], i;
  for (i = 0; i < 18; i++) {
    var ns = tabla[i], va = [], vb = [];
    ladoA.forEach(function (k) { if (ns[k] != null) va.push(ns[k]); });
    ladoB.forEach(function (k) { if (ns[k] != null) vb.push(ns[k]); });
    va.sort(function (p, q) { return p - q; });
    vb.sort(function (p, q) { return p - q; });
    if (!va.length || !vb.length) { hoyos.push({ a: null, b: null, a2: null, b2: null, gana: null, por: '' }); continue; }
    var gana = va[0] < vb[0] ? 'a' : (vb[0] < va[0] ? 'b' : '');
    var por = gana ? 'primera' : '';
    if (gana === '' && segunda && va.length > 1 && vb.length > 1) {
      if (va[1] < vb[1]) { gana = 'a'; por = 'segunda'; }
      else if (vb[1] < va[1]) { gana = 'b'; por = 'segunda'; }
    }
    hoyos.push({ a: va[0], b: vb[0], a2: va.length > 1 ? va[1] : null, b2: vb.length > 1 ? vb[1] : null,
                 gana: gana, por: por });
  }
  var arriba = 0, jugados = 0, cerradoEn = 0;
  for (i = 0; i < 18; i++) {
    if (hoyos[i].gana === null) break;
    jugados++;
    if (hoyos[i].gana === 'a') arriba++; else if (hoyos[i].gana === 'b') arriba--;
    if (Math.abs(arriba) > 18 - jugados) { cerradoEn = jugados; break; }
  }
  var m = { ladoA: ladoA, ladoB: ladoB, hoyos: hoyos, arriba: arriba, jugados: jugados, cerradoEn: cerradoEn };
  var dif = Math.abs(arriba), restan = 18 - jugados;
  if (!jugados) m.texto = 'sin empezar';
  else if (cerradoEn) m.texto = prNombresLado(arriba > 0 ? ladoA : ladoB) + ' ganó ' +
    (restan > 0 ? dif + '&' + restan : dif + ' arriba');
  else if (jugados === 18 && arriba === 0) m.texto = 'empatados';
  else if (arriba === 0) m.texto = 'iguales · hoyo ' + jugados;
  else m.texto = prNombresLado(arriba > 0 ? ladoA : ladoB) + ' ' + dif + ' arriba · hoyo ' + jugados;
  return m;
}

/* Sindicato de un trío sobre los mismos netos */
function prSindicato(trio, tabla) {
  var pts = [0, 0, 0], jugados = 0, i, x;
  for (i = 0; i < 18; i++) {
    var tn = trio.map(function (k) { return tabla[i][k]; });
    if (tn.some(function (v) { return v == null; })) continue;
    jugados++;
    var p = puntosSindicato(tn);
    for (x = 0; x < 3; x++) pts[x] += p[x];
  }
  var s = { trio: trio, puntos: pts, jugados: jugados };
  var mejor = Math.max.apply(null, pts);
  var lideres = trio.filter(function (k, x) { return pts[x] === mejor; });
  s.texto = !jugados ? 'sin empezar'
    : (lideres.length > 1 ? 'iguales en ' + mejor + ' pts' : prNombresLado(lideres) + ' ' + mejor + ' pts');
  return s;
}

/* Todo junto: se cargan los golpes una sola vez y salen todas las alternativas */
function prTodo() {
  var tabla = prTabla(), n = PR.jugadores.length, i;
  var r = { tabla: tabla, jugados: 0, bruto: [], neto: [] };
  PR.jugadores.forEach(function (j, k) {
    var b = 0, ne = 0, hay = 0;
    for (i = 0; i < 18; i++) {
      if (j.hoyos[i] == null) continue;
      hay++; b += j.hoyos[i]; ne += tabla[i][k];
    }
    r.bruto.push(b); r.neto.push(ne);
    if (hay > r.jugados) r.jugados = hay;
  });
  r.matches = prParejas(n).map(function (p) { return prMatch(p.a, p.b, tabla, PR.segunda !== false); });
  r.sindicatos = prTrios(n).map(function (t) { return prSindicato(t, tabla); });
  return r;
}

/* Una línea con todo, para dejar en la planilla */
function prTextoGuardado(r) {
  var partes = r.matches.map(function (m) {
    return prNombresLado(m.ladoA) + ' vs ' + prNombresLado(m.ladoB) + ': ' + m.texto;
  });
  r.sindicatos.forEach(function (s) {
    partes.push('Sindicato ' + s.trio.map(function (k, x) {
      return nombreCorto(PR.jugadores[k].nombre) + ' ' + s.puntos[x];
    }).join('/'));
  });
  return partes.join(' | ');
}

/* ============ partida rápida modo Ryder ============
   Cuatro jugadores, dos bandos de a dos. Uno anota los golpes de los cuatro y
   con esos mismos golpes se ve cómo vendría el día en las cuatro modalidades
   de la Ryder: four-ball, foursome, scramble e individual (dos singles).
   El foursome y el scramble se juegan con una pelota por equipo, así que acá
   se estiman con los golpes de cada uno:
   - foursome: el promedio de los dos de la pareja;
   - scramble: el mejor de los dos (la pelota que elegirían). */
var RYDER_PR = [{ nombre: 'Benve', hcp: 16 }, { nombre: 'Sebas', hcp: 12 },
                { nombre: 'Luqui', hcp: 13 }, { nombre: 'Fran', hcp: 20 }];
var PR_PTS = { fourball: 1, foursome: 1, scramble: 1, singles: 2 };

function prNuevaRyder() {
  var p = prNueva();
  p.ryder = true; p.cancha = 'jockey-azul'; p.pareja = null; p.segunda = true;
  p.jugadores = RYDER_PR.map(function (j) { return { nombre: j.nombre, hcp: j.hcp, hoyos: nulos() }; });
  return p;
}
function ryHcp(k) { return numeroHcp(PR.jugadores[k].hcp) || 0; }
function ryParejaAuto() {                 // la más pareja por suma de handicaps
  var ps = prParejas(4), mejor = 0, dif = Infinity;
  ps.forEach(function (p, x) {
    var d = Math.abs(ryHcp(p.a[0]) + ryHcp(p.a[1]) - ryHcp(p.b[0]) - ryHcp(p.b[1]));
    if (d < dif) { dif = d; mejor = x; }
  });
  return mejor;
}
function ryPareja() { var k = PR.pareja; return (k == null || !prParejas(4)[k]) ? ryParejaAuto() : k; }
function ryLados() { return prParejas(4)[ryPareja()]; }
// En los singles se cruzan por handicap: el mejor de un lado contra el mejor del otro.
function rySingles(l) {
  var orden = function (x, y) { return ryHcp(x) - ryHcp(y); };
  var a = l.a.slice().sort(orden), b = l.b.slice().sort(orden);
  return [[a[0], b[0]], [a[1], b[1]]];
}
function ryNombres(lado) { return lado.map(function (k) { return nombreCorto(PR.jugadores[k].nombre); }).join(' y '); }

/* Match play genérico sobre dos tiras de netos (null = hoyo sin cargar).
   na2/nb2 (opcional, four-ball): la segunda bola de cada lado desempata el hoyo. */
function ryMatch(na, nb, na2, nb2) {
  var N = 18, hoyos = [], i, arriba = 0, jugados = 0, cerradoEn = 0;
  for (i = 0; i < N; i++) {
    var a = na[i], b = nb[i], gana = (a == null || b == null) ? null : (a < b ? 'a' : (b < a ? 'b' : '')), por = gana ? 'primera' : '';
    if (gana === '' && na2 && nb2 && na2[i] != null && nb2[i] != null && na2[i] !== nb2[i]) {
      gana = na2[i] < nb2[i] ? 'a' : 'b'; por = 'segunda';
    }
    hoyos.push({ a: a, b: b, a2: na2 ? na2[i] : null, b2: nb2 ? nb2[i] : null, gana: gana, por: por });
  }
  for (i = 0; i < N; i++) {
    if (hoyos[i].gana === null) break;
    jugados++;
    if (hoyos[i].gana === 'a') arriba++; else if (hoyos[i].gana === 'b') arriba--;
    if (Math.abs(arriba) > N - jugados) { cerradoEn = jugados; break; }
  }
  var m = { hoyos: hoyos, arriba: arriba, jugados: jugados, cerradoEn: cerradoEn, restan: N - jugados,
            lider: arriba > 0 ? 'a' : (arriba < 0 ? 'b' : null) };
  m.cerrado = !!cerradoEn || jugados === N;
  var dif = Math.abs(arriba);
  if (!jugados) { m.val = '–'; m.pie = 'sin empezar'; }
  else if (cerradoEn) { m.val = m.restan > 0 ? dif + '&' + m.restan : dif + ' arriba'; m.pie = 'cerrado en el hoyo ' + jugados; }
  else if (jugados === N && !arriba) { m.val = 'AS'; m.pie = 'empatado'; }
  else { m.val = arriba ? dif + ' arriba' : 'AS'; m.pie = 'hoyo ' + jugados + ' · quedan ' + m.restan; }
  return m;
}
// Golpes de cada uno en un hoyo, sólo si están los dos (o los cuatro) cargados
function ryGolpes(lado, i) {
  var gs = lado.map(function (k) { return PR.jugadores[k].hoyos[i]; });
  return gs.some(function (g) { return g == null; }) ? null : gs;
}

function prRyder() {
  var c = canchaPR(PR.cancha), l = ryLados(), pct = prPct(), i;
  var ph = function (k) { return hcpDeJuego(PR.jugadores[k].hcp, pct); };
  var siDe = function (i) { return Number(c.si[i]) || (i + 1); };
  var r = { lados: l, mods: [] };

  // Four-ball: mejor bola neta, todos contra el más bajo de los cuatro
  var g4 = [0, 1, 2, 3].map(function (k) { return golpesPR(k, [0, 1, 2, 3]); });
  // Si las mejores empatan, desempata la segunda bola (Andres, 26/11).
  var fbNeto = function (lado, pos) {
    var t = [];
    for (i = 0; i < 18; i++) {
      var gs = ryGolpes(lado, i);
      t.push(gs ? gs.map(function (g, x) { return g - golpesDif(g4[lado[x]], siDe(i)); })
        .sort(function (p, q) { return p - q; })[pos] : null);
    }
    return t;
  };
  var fb = ryMatch(fbNeto(l.a, 0), fbNeto(l.b, 0), fbNeto(l.a, 1), fbNeto(l.b, 1));
  fb.clave = 'fourball'; fb.nombre = 'Four-ball'; fb.como = 'mejor bola neta, desempata la segunda';
  r.mods.push(fb);

  // Foursome: una pelota por pareja (acá, el promedio de los dos). Handicap del
  // lado = promedio de los handicaps de juego; recibe la diferencia el más alto.
  var cru = function (k) { return hcpCrudoPR(PR.jugadores[k]); };
  var hA = (cru(l.a[0]) + cru(l.a[1])) / 2, hB = (cru(l.b[0]) + cru(l.b[1])) / 2;
  var difFs = Math.round(pct * Math.abs(hA - hB) + 1e-9), recFs = hA > hB ? 'a' : 'b';
  var fsNeto = function (lado, quien) {
    var t = [];
    for (i = 0; i < 18; i++) {
      var gs = ryGolpes(lado, i);
      t.push(gs ? (gs[0] + gs[1]) / 2 - (quien === recFs ? golpesDif(difFs, siDe(i)) : 0) : null);
    }
    return t;
  };
  var fs = ryMatch(fsNeto(l.a, 'a'), fsNeto(l.b, 'b'));
  fs.clave = 'foursome'; fs.nombre = 'Foursome'; fs.como = 'promedio de la pareja';
  fs.dif = difFs; fs.recibe = difFs ? recFs : null;
  r.mods.push(fs);

  // Scramble: medal neto. Golpes del equipo = el mejor de los dos en cada hoyo.
  // Handicap del equipo: 35% del más bajo + 15% del más alto (scramble de a dos, 18 hoyos).
  var hcpSc = function (lado) {
    var hs = lado.map(ryHcp).sort(function (x, y) { return x - y; });
    return r1(hs[0] * 0.35 + hs[1] * 0.15);
  };
  var scLado = function (lado) {
    var s = { hcp: hcpSc(lado), thru: 0, bruto: 0, parJug: 0, hoyos: [] };
    for (i = 0; i < 18; i++) {
      var gs = ryGolpes(lado, i), g = gs ? Math.min(gs[0], gs[1]) : null;
      s.hoyos.push(g);
      if (g != null) { s.thru++; s.bruto += g; s.parJug += Number(c.par[i]) || 4; }
    }
    s.completo = s.thru === 18;
    s.neto = s.completo ? r1(s.bruto - s.hcp) : null;
    s.proy = s.thru ? (s.bruto - s.parJug) - s.hcp * s.thru / 18 : null;
    return s;
  };
  var sa = scLado(l.a), sb = scLado(l.b);
  var sc = { clave: 'scramble', nombre: 'Scramble', como: 'medal neto, el mejor de los dos', medal: true, sa: sa, sb: sb,
             jugados: Math.min(sa.thru, sb.thru), hoyos: [] };
  for (i = 0; i < 18; i++) sc.hoyos.push({ a: sa.hoyos[i], b: sb.hoyos[i],
    gana: (sa.hoyos[i] == null || sb.hoyos[i] == null) ? null : (sa.hoyos[i] < sb.hoyos[i] ? 'a' : (sb.hoyos[i] < sa.hoyos[i] ? 'b' : '')) });
  sc.cerrado = sa.completo && sb.completo;
  var dsc = sc.cerrado ? r1(sb.neto - sa.neto) : (sa.thru && sb.thru ? r1(sb.proy - sa.proy) : 0);
  sc.arriba = dsc; sc.lider = dsc > 0 ? 'a' : (dsc < 0 ? 'b' : null);
  if (!sa.thru || !sb.thru) { sc.val = '–'; sc.pie = 'sin empezar'; }
  else {
    var ab = Math.abs(dsc);
    sc.val = ab ? fmtNum(ab) + (ab === 1 ? ' golpe' : ' golpes') : 'AS';
    sc.pie = sc.cerrado ? 'final · neto ' + fmtNum(sa.neto) + ' contra ' + fmtNum(sb.neto)
                        : 'neto proyectado · hoyo ' + sc.jugados;
  }
  r.mods.push(sc);

  // Individual: dos singles, cada uno con la diferencia entre los dos
  r.singles = rySingles(l).map(function (par) {
    var gs1 = {}; gs1[par[0]] = golpesPR(par[0], par); gs1[par[1]] = golpesPR(par[1], par);
    var tira = function (k) {
      var t = [];
      for (i = 0; i < 18; i++) {
        var g = PR.jugadores[k].hoyos[i];
        t.push(g == null ? null : g - golpesDif(gs1[k], siDe(i)));
      }
      return t;
    };
    var m = ryMatch(tira(par[0]), tira(par[1]));
    m.ka = par[0]; m.kb = par[1];
    m.dif = Math.max(gs1[par[0]], gs1[par[1]]);
    m.recibe = gs1[par[0]] > gs1[par[1]] ? par[0] : (gs1[par[1]] > gs1[par[0]] ? par[1] : null);
    return m;
  });

  // Puntos: lo cerrado vale entero; lo que está en juego, "si terminara ahora"
  var pts = function (m, valor) {
    if (!m.cerrado && !(m.jugados || 0)) return [0, 0];
    return m.lider === 'a' ? [valor, 0] : (m.lider === 'b' ? [0, valor] : [valor / 2, valor / 2]);
  };
  r.ptsA = 0; r.ptsB = 0; r.enJuego = 0; r.definidos = 0;
  r.mods.forEach(function (m) {
    var p = pts(m, 1); r.ptsA += p[0]; r.ptsB += p[1];
    if (m.cerrado) r.definidos++; else if (m.jugados) r.enJuego++;
  });
  r.singles.forEach(function (m) {
    var p = pts(m, 1); r.ptsA += p[0]; r.ptsB += p[1];
    if (m.cerrado) r.definidos++; else if (m.jugados) r.enJuego++;
  });
  return r;
}

// Color de cada bando: el lado A en rojo y el B en azul, como USA y Europa.
function ryClase(lider) { return lider === 'a' ? ' es-rojo' : (lider === 'b' ? ' es-azul' : ' es-iguales'); }
function ryEstado(m, nombreA, nombreB, titulo) {
  var quien = !m.jugados && !m.cerrado ? titulo + ' · sin empezar'
    : titulo + ' · ' + (m.lider === 'a' ? nombreA : (m.lider === 'b' ? nombreB : 'van iguales'));
  return '<div class="estado-match' + (m.jugados ? ryClase(m.lider) : ' es-iguales') + '">' +
    '<span class="em-quien">' + esc(quien) + '</span><b class="em-val">' + esc(m.val) + '</b>' +
    '<span class="em-pie">' + esc(m.pie) + '</span></div>';
}
function ryTira(m, fila) {                    // los hoyos de un match, pintados por quién lo ganó
  var h = '<div class="p-hoyos">';
  m.hoyos.forEach(function (x, k) {
    if (m.cerradoEn && k >= m.cerradoEn) { h += '<i class="fin">' + (k + 1) + '</i>'; return; }
    var cls = x.gana === 'a' ? 'u' : (x.gana === 'b' ? 'e' : (x.gana === '' ? 'h' : ''));
    h += '<i class="' + cls + '">' + (k + 1) + '</i>';
  });
  return h + '</div>';
}

function prSelectorPareja() {
  var sel = ryPareja(), auto = ryParejaAuto();
  return '<div class="ry-parejas">' + prParejas(4).map(function (p, x) {
    return '<button data-acc="pr-pareja" data-v="' + x + '" aria-pressed="' + (sel === x) + '">' +
      '<span class="txt-rojo">' + esc(ryNombres(p.a)) + '</span><i>vs</i>' +
      '<span class="txt-azul">' + esc(ryNombres(p.b)) + '</span>' +
      (x === auto ? '<small>la más pareja</small>' : '') + '</button>';
  }).join('') + '</div>';
}

function prVistaArmadoRyder() {
  var l = ryLados(), s = rySingles(l);
  return '<div class="pila">' +
    nota('<div class="candado"><span>🏆</span><span><b>Partida rápida modo Ryder.</b> Cuatro jugadores en dos parejas. ' +
    'Uno anota los golpes de los cuatro y con esos mismos golpes se ve, hoyo por hoyo, cómo vendría el día en ' +
    '<b>four-ball, foursome, scramble e individual</b>.</span></div>') +
    '<section class="card"><div class="sec-tit"><h2>Jugadores</h2><span class="eyebrow">nombre y hcp</span></div>' +
    prEditorJugadores(false) +
    nota('<div class="candado"><span>✏️</span><span>Vienen cargados con el handicap de la planilla de la gira. ' +
    'Si alguno cambió, tocalo acá.</span></div>') + '</section>' +
    '<section class="card"><div class="sec-tit"><h2>Parejas</h2></div>' + prSelectorPareja() +
    '<p class="ry-cruces">Individual: <b>' + esc(nombreCorto(PR.jugadores[s[0][0]].nombre)) + '</b> vs <b>' +
    esc(nombreCorto(PR.jugadores[s[0][1]].nombre)) + '</b> y <b>' + esc(nombreCorto(PR.jugadores[s[1][0]].nombre)) +
    '</b> vs <b>' + esc(nombreCorto(PR.jugadores[s[1][1]].nombre)) + '</b></p>' +
    nota('<div class="candado"><span>🤝</span><span>Los singles se cruzan por handicap: el más bajo de cada pareja contra ' +
    'el más bajo de la otra. Las parejas se pueden cambiar también en medio de la vuelta y se recalcula todo.</span></div>') +
    '</section>' +
    '<section class="card"><div class="sec-tit"><h2>Cancha</h2></div>' +
    '<div class="grid2" style="grid-template-columns:1fr 1fr;gap:8px">' +
    CANCHAS_PR.map(function (c) {
      var tot = c.par.reduce(function (a, b) { return a + b; }, 0);
      return '<button class="pr-op" data-acc="pr-cancha" data-v="' + c.id + '" aria-pressed="' +
        (PR.cancha === c.id) + '">' + esc(c.nombre) + '<i>par ' + tot + '</i></button>';
    }).join('') + '</div></section>' +
    '<section class="card"><div class="sec-tit"><h2>Handicap del match</h2></div>' + prSelectorPct() +
    nota('<div class="candado"><span>⚖️</span><span>' + prTextoPct() + ' En la Ryder se juega al 85%.</span></div>') + '</section>' +
    '<div class="acc"><button class="btn pri" data-acc="pr-empezar" style="flex:1;padding:13px">Empezar la partida</button></div>' +
    '</div>';
}

/* Lo que pasó en ESTE hoyo en cada modalidad */
function ryHoyoDetalle(rr, i) {
  var l = rr.lados, nA = ryNombres(l.a), nB = ryNombres(l.b);
  var res = function (x, a, b) {
    if (x.gana === null) return '–';
    return x.gana === '' ? 'se reparte' : (x.gana === 'a' ? a : b);
  };
  var fila = function (titulo, x, a, b, cifras) {
    return '<div class="hm-fila ry-hm"><span class="hm-tic' + (x.gana === 'a' ? ' r' : (x.gana === 'b' ? ' a' : '')) + '"></span>' +
      '<span class="hm-quien">' + esc(titulo) + '</span>' +
      '<b class="' + (x.gana === 'a' ? 'txt-rojo' : (x.gana === 'b' ? 'txt-azul' : '')) + '">' +
      (cifras ? '<i>' + cifras + '</i>' : '') + esc(res(x, a, b)) + '</b></div>';
  };
  var num = function (v) { return v == null ? '·' : fmtNum(v); };
  var h = '<div class="pr-hm"><h4>Este hoyo · las cuatro modalidades</h4>';
  rr.mods.forEach(function (m) {
    var x = m.hoyos[i], fuera = m.cerradoEn && i >= m.cerradoEn;
    h += fila(m.nombre + (fuera ? ' (ya cerrado)' : ''), fuera ? { gana: null } : x, nA, nB,
      x.a == null ? '' : num(x.a) + '–' + num(x.b) + (m.medal ? ' golpes' : ' netos') +
        (x.por === 'segunda' ? ' · 2ª bola ' + num(x.a2) + '–' + num(x.b2) : ''));
  });
  rr.singles.forEach(function (m) {
    var x = m.hoyos[i], a = nombreCorto(PR.jugadores[m.ka].nombre), b = nombreCorto(PR.jugadores[m.kb].nombre);
    var fuera = m.cerradoEn && i >= m.cerradoEn;
    h += fila('Individual ' + a + ' vs ' + b + (fuera ? ' (ya cerrado)' : ''), fuera ? { gana: null } : x, a, b,
      x.a == null ? '' : x.a + '–' + x.b + ' netos');
  });
  return h + '</div>';
}

function ryResumen(rr) {
  var l = rr.lados, nA = ryNombres(l.a), nB = ryNombres(l.b);
  var tot = rr.ptsA + rr.ptsB, pa = tot ? Math.round(rr.ptsA / tot * 100) : 50;
  var h = '<section class="card"><div class="sec-tit"><h2>Así vendría el día</h2>' +
    '<span class="eyebrow">' + (rr.definidos + rr.enJuego) + ' de 5 en juego</span></div>' +
    '<div class="ry-marcador"><div class="txt-rojo"><b>' + fmtPunto(rr.ptsA) + '</b><span>' + esc(nA) + '</span></div>' +
    '<div class="txt-azul"><b>' + fmtPunto(rr.ptsB) + '</b><span>' + esc(nB) + '</span></div></div>' +
    '<div class="barra-eq"><i class="r" style="width:' + pa + '%"></i><i class="a" style="width:' + (100 - pa) + '%"></i></div>' +
    '<div class="meta-eq"><span>' + rr.enJuego + ' en juego</span><span>' + rr.definidos + ' definidos</span></div>' +
    nota('<div class="candado"><span>🏆</span><span>Un punto por modalidad: four-ball, foursome y scramble, y uno por cada ' +
    'single (5 en total). Lo que está en juego suma como si terminara ahora: el que va arriba se lleva el punto y si van iguales, medio.</span></div>') +
    '</section>';

  rr.mods.forEach(function (m) {
    h += '<section class="card"><div class="sec-tit"><h2>' + esc(m.nombre) + '</h2><span class="eyebrow">' + esc(m.como) + '</span></div>' +
      ryEstado(m, nA, nB, m.nombre) + ryTira(m);
    if (m.clave === 'foursome') h += '<p class="ry-cruces">' + (m.recibe ? '<b>' + esc(ryNombres(l[m.recibe])) + '</b> recibe ' + m.dif +
      ' golpe' + (m.dif === 1 ? '' : 's') : 'Sin golpes de diferencia') + '</p>';
    if (m.clave === 'scramble') h += '<div class="sc-res">' + [[m.sa, nA, 'txt-rojo'], [m.sb, nB, 'txt-azul']].map(function (x) {
      var s = x[0];
      return '<div class="sc-l"><span class="' + x[2] + '">' + esc(x[1]) + '</span><span>' +
        (s.completo ? 'Neto <b>' + fmtNum(s.neto) + '</b> <i>(' + s.bruto + ' − ' + fmtNum(s.hcp) + ')</i>'
                    : (s.thru ? 'Bruto ' + s.bruto + ' en ' + s.thru + ' · ' + signo(s.bruto - s.parJug) : 'Sin empezar')) +
        '</span><span>hcp ' + fmtNum(s.hcp) + '</span></div>';
    }).join('') + '</div>';
    h += '</section>';
  });

  h += '<section class="card"><div class="sec-tit"><h2>Individual</h2><span class="eyebrow">dos singles</span></div>';
  rr.singles.forEach(function (m) {
    var a = nombreCorto(PR.jugadores[m.ka].nombre), b = nombreCorto(PR.jugadores[m.kb].nombre);
    h += ryEstado(m, a, b, a + ' vs ' + b) + ryTira(m) +
      '<p class="ry-cruces">' + (m.recibe != null ? '<b>' + esc(nombreCorto(PR.jugadores[m.recibe].nombre)) + '</b> recibe ' + m.dif +
        ' golpe' + (m.dif === 1 ? '' : 's') : 'Sin golpes de diferencia') + '</p>';
  });
  h += '</section>';

  h += nota('<div class="candado"><span>🧮</span><span><b>Four-ball:</b> mejor bola neta de cada pareja; si empatan, desempata la ' +
    '<b>segunda bola</b> (la peor de cada pareja) y si también empatan, hoyo empatado. El más bajo de los cuatro va ' +
    'scratch. <b>Foursome:</b> se juega con una pelota por pareja; acá se estima con el <b>promedio</b> de los dos, y la pareja ' +
    'de handicap más alto recibe la diferencia entre los promedios. <b>Scramble:</b> medal neto con el <b>mejor golpe de los dos</b> ' +
    'en cada hoyo; handicap del equipo 35% del más bajo + 15% del más alto. <b>Individual:</b> match play, cada uno contra el ' +
    'de su mismo lugar en la otra pareja. Los colores son los de los bandos: rojo la primera pareja, azul la segunda.</span></div>');
  return h;
}

function ryTextoGuardado(rr) {
  var l = rr.lados, nA = ryNombres(l.a), nB = ryNombres(l.b);
  var quien = function (m, a, b) { return m.lider === 'a' ? a : (m.lider === 'b' ? b : 'iguales'); };
  var partes = rr.mods.map(function (m) { return m.nombre + ': ' + quien(m, nA, nB) + ' ' + m.val; });
  rr.singles.forEach(function (m) {
    var a = nombreCorto(PR.jugadores[m.ka].nombre), b = nombreCorto(PR.jugadores[m.kb].nombre);
    partes.push(a + ' vs ' + b + ': ' + quien(m, a, b) + ' ' + m.val);
  });
  partes.push('Total ' + nA + ' ' + fmtPunto(rr.ptsA) + ' – ' + fmtPunto(rr.ptsB) + ' ' + nB);
  return partes.join(' | ');
}

/* ============ modo testeo ============ */
var GIRA_TEST = [   // equipos del draft del 18/11
  ['Matías Arizu', 'Mati', 4, 'rojo'], ['Sebastián Bergadá', 'Sebas', 12, 'azul'],
  ['Lucas Santamarina', 'Luqui', 13, 'rojo'], ['Andrés Benvenuto', 'Benve', 16, 'azul'],
  ['Ignacio Paz', 'Ini', 18, 'rojo'], ['Bautista Boero', 'Boa', 28, 'rojo'],
  ['Francisco Socas', 'Fran', 20, 'azul'], ['Bautista Caputo', 'Bauti', 25, 'azul'],
  ['Tobías Benítez Cruz', 'Toba', 28, 'azul'], ['Santiago Beccar Varela', 'Nari', 30, 'rojo'],
  ['Joaquín Viboud', 'Vibu', 35, 'azul'], ['Facundo Urtubey', 'Chino', 35, 'rojo']
];
var APELLIDOS = ['Urtubey', 'Benvenuto', 'Benítez Cruz', 'Socas', 'Bergadá', 'Beccar Varela',
                 'Caputo', 'Santamarina', 'Arizu', 'Viboud', 'Paz', 'Boero'];

function golpeFicticio(par, hcp) {
  var extra = hcp / 18;                       // golpes de más esperados por hoyo
  var r = Math.random(), d;
  if (r < 0.05) d = -1;                       // birdie
  else if (r < 0.45) d = 0;                   // par
  else if (r < 0.85) d = 1;                   // bogey
  else d = 2;                                 // doble
  if (Math.random() < extra * 0.5) d += 1;    // los de handicap alto pinchan más seguido
  return Math.max(1, par + d);
}

function generarTest() {
  var base = leerLS(LS.est, null);
  var canchas = (base && base.canchas && base.canchas.length >= 3)
    ? JSON.parse(JSON.stringify(base.canchas))
    : [{ id: 'acantilados', dia: 1, nombre: 'Acantilados Golf · Azul', confirmada: true,
         par: [4,4,5,4,3,5,3,4,4, 5,3,4,4,4,5,3,4,4], si: [3,9,7,1,17,5,15,13,11, 12,16,10,14,4,2,18,8,6] },
       { id: 'miramar', dia: 2, nombre: 'Miramar Links', confirmada: true,
         par: [4,3,4,4,5,5,3,4,4, 5,4,3,4,4,5,3,4,4], si: [1,13,17,11,7,9,15,3,5, 18,10,14,12,6,2,16,8,4] },
       { id: 'catedral', dia: 3, nombre: 'La Catedral', confirmada: true,
         par: [4,3,5,4,3,4,5,3,4,4,4,3,5,3,4,4,4,4], si: [3,13,1,11,15,7,5,17,9,14,8,16,4,18,6,10,2,12] }];
  if (!canchas.some(function (c) { return c.id === 'marayui'; }))
    canchas.splice(2, 0, { id: 'marayui', dia: 2, nombre: 'Marayui Golf', confirmada: true,
      par: [4,4,4,3,4,4,5,3,5, 4,4,4,3,4,4,5,3,5], si: [7,9,11,15,5,13,3,17,1, 6,12,10,18,2,14,8,16,4] });
  canchas = ordenarCanchas(canchas);
  var rota = ['fourball', 'fourball', 'singles'], kf = 0;
  canchas.forEach(function (c) { c.formato = FORMATO_GIRA[c.id] || rota[kf++ % 3]; });
  canchas = canchas.filter(function (c) { return ORDEN_GIRA.indexOf(c.id) >= 0; }).length >= 4
    ? canchas.filter(function (c) { return ORDEN_GIRA.indexOf(c.id) >= 0; }) : canchas;

  // Los 12 de la gira con su handicap real y equipos FICTICIOS (parejos por handicap),
  // capitanes Mati (Team USA) y Sebas (Team Europe). Vos entrás como organizador.
  var jugadores = GIRA_TEST.map(function (x, i) {
    return { matricula: String(9001 + i), nombre: x[0], apodo: x[1], handicap: x[2],
             equipo: x[3], rol: x[1] === 'Benve' ? 'admin' : 'jugador', club: '', fotoId: '' };
  });

  var tarjetas = [];
  canchas.forEach(function (c) {
    if (c.formato === 'scramble') return;          // en el scramble no hay tarjetas individuales
    jugadores.forEach(function (j) {
      tarjetas.push({ cancha: c.id, matricula: j.matricula,
        hoyos: c.par.map(function (par) { return golpeFicticio(par, j.handicap); }) });
    });
  });

  var porHcp = function (a, b) { return a.handicap - b.handicap; };
  var usa = jugadores.filter(function (j) { return j.equipo === 'rojo'; }).sort(porHcp);
  var eur = jugadores.filter(function (j) { return j.equipo === 'azul'; }).sort(porHcp);
  var partidos = [], tarjetasEquipo = [];
  canchas.forEach(function (c) {
    var lista = [], i;
    if (c.formato === 'singles') {
      for (i = 0; i < Math.min(usa.length, eur.length); i++)
        lista.push({ usa: [usa[i].matricula], eur: [eur[i].matricula] });
    } else {
      // Acantilados: el mejor con el peor; Miramar: de a dos por handicap (otras parejas)
      var deADos = function (eq) { var r = []; for (var q = 0; q + 1 < eq.length; q += 2) r.push([String(eq[q].matricula), String(eq[q + 1].matricula)]); return r; };
      var arma = c.id === 'miramar' ? deADos : duplas;
      var pu = c.formato === 'scramble' ? trios(usa) : arma(usa), pe = c.formato === 'scramble' ? trios(eur) : arma(eur);
      if (c.id === 'miramar') pe = pe.slice(1).concat(pe.slice(0, 1));   // otros cruces
      for (i = 0; i < Math.min(pu.length, pe.length); i++) lista.push({ usa: pu[i], eur: pe[i] });
    }
    lista.forEach(function (m, k) {
      var id = c.id + '-' + (k + 1);
      partidos.push({ id: id, cancha: c.id, formato: c.formato, usa: m.usa, eur: m.eur });
      if (unaPelota(c.formato)) {
        ['usa', 'eur'].forEach(function (lado) {
          var hcp = m[lado].reduce(function (s, mat) { return s + jugador2(jugadores, mat).handicap; }, 0) / m[lado].length;
          var te = { partido: id, lado: lado,
            hoyos: c.par.map(function (par) { return golpeFicticio(par, hcp * 0.7); }) };
          if (c.formato === 'scramble') {
            te.hoyos = te.hoyos.map(function (g, k) { return k < 9 ? Math.max(2, g - 1) : null; });
            te.salidas = te.hoyos.map(function (g, k) { return k < 9 ? m[lado][k % m[lado].length] : null; });
          }
          tarjetasEquipo.push(te);
        });
      }
    });
  });

  // Handicap de cancha del día (como el que da la tarjeta de cada club, por slope)
  var slope = { acantilados: 1.08, miramar: 1.12, catedral: 1.05 }, hcpC = {};
  canchas.forEach(function (c) {
    if (!slope[c.id]) return;
    hcpC[c.id] = {};
    jugadores.forEach(function (j) { hcpC[c.id][j.matricula] = Math.round(j.handicap * slope[c.id]); });
  });

  return {
    torneo: { nombre: 'Ryder MDQ', sede: 'Mar del Plata', edicion: '2026' },
    hcpCancha: hcpC,
    equipos: { azul: { nombre: 'Team Europe', capitan: '9002' }, rojo: { nombre: 'Team USA', capitan: '9001' } },
    jugadores: jugadores, canchas: canchas, tarjetas: tarjetas,
    partidos: partidos, tarjetasEquipo: tarjetasEquipo,
    sello: new Date().toISOString(), esTest: true
  };
}
function jugador2(lista, mat) {
  for (var i = 0; i < lista.length; i++) if (String(lista[i].matricula) === String(mat)) return lista[i];
  return { handicap: 18 };
}
/* Escenarios del testeo (Andres, 20/11), botones abajo a la derecha:
   completa = torneo terminado; cero = nada jugado ni armado; pre-<cancha> = las canchas
   anteriores jugadas completas y la de ese día con las líneas y el handicap de cancha
   listos, sin golpes. Las que vienen después, sin líneas (se arman la noche anterior). */
var ESCENARIOS = [['completa', 'Ryder completa'], ['cero', 'Ryder a cero'], ['acantilados', 'Pre-Acantilados'],
                  ['miramar', 'Pre-Miramar'], ['marayui', 'Pre-Marayui'], ['catedral', 'Pre-Catedral']];
function aplicarEscenario(T, esc) {
  var k = esc === 'completa' ? 99 : (esc === 'cero' ? -1 : ORDEN_GIRA.indexOf(esc));
  var pos = function (cid) { var q = ORDEN_GIRA.indexOf(cid); return q < 0 ? 99 : q; };
  var vivos = {};
  T.partidos = T.partidos.filter(function (m) {
    var q = pos(m.cancha), queda = esc !== 'cero' && q <= k;
    if (queda && q < k) vivos[m.id] = 1;            // jugado: conserva su tarjeta de equipo
    return queda;
  });
  T.tarjetas = T.tarjetas.filter(function (t) { return pos(t.cancha) < k; });
  T.tarjetasEquipo = T.tarjetasEquipo.filter(function (t) { return vivos[t.partido]; });
  Object.keys(T.hcpCancha || {}).forEach(function (cid) { if (pos(cid) > k) delete T.hcpCancha[cid]; });
  T.escenario = esc;
  return T;
}
function escenarioTest(esc) {
  if (!TEST) PROD = E;
  E = aplicarEscenario(generarTest(), esc);
  guardarLS('gtm-test-v82', E);
  TEST = true; guardarLS('gtm-test-on', true);
  TPEND = []; testGuardarSync(); testNuevo(E);     // el escenario nuevo vale para todos los dispositivos
  arrancarReloj();
  UI.yoTest = (E.jugadores.filter(function (j) { return j.rol === 'admin'; })[0] || E.jugadores[0]).matricula;
  UI.lineas = {}; UI.hoyo = 0; UI.armando = null; UI.modoCarga = null;
  UI.tab = 'cargar'; UI.canchaLb = 'general';
  UI.canchaRyder = ORDEN_GIRA.indexOf(esc) >= 0 ? esc : 'general';
  UI.cancha = ORDEN_GIRA.indexOf(esc) >= 0 ? esc : E.canchas[0].id;
  guardarUI(); pintar(); window.scrollTo(0, 0);
}
function guardarTest() { if (TEST) guardarLS('gtm-test-v82', E); }

/* ============ testeo compartido entre dispositivos (25/11) ============
   Antes el testeo vivía solo en cada celular: lo que se anotaba en el teléfono
   no aparecía en el iPad. Ahora el servidor guarda el testeo y la lista de
   cambios (golpes, líneas, perfiles…); cada dispositivo aplica esa lista en el
   mismo orden, así todos ven lo mismo en pocos segundos.
   TC = lo confirmado por el servidor ({ rev, estado }); TPEND = cambios de este
   dispositivo que todavía no subieron. Lo que se ve es TC + TPEND. */
var TC = leerLS('gtm-test-conf', null);
var TPEND = leerLS('gtm-test-pend', []);
var TSYNC = '';                  // '' | 'ok' | 'local' (planilla sin actualizar) | 'error'
var tEnVuelo = false, tProx = null;
function clonar(o) { return JSON.parse(JSON.stringify(o)); }
function sinFotos(S) { var c = clonar(S); (c.jugadores || []).forEach(function (j) { delete j.foto; }); return c; }
function ponerGolpe(x) {
  var k = Number(x.hoyo) - 1, t = null, i;
  if (!(k >= 0 && k < 18) || !E) return;
  if (x.partido) {
    E.tarjetasEquipo = E.tarjetasEquipo || [];
    for (i = 0; i < E.tarjetasEquipo.length; i++)
      if (E.tarjetasEquipo[i].partido === x.partido && E.tarjetasEquipo[i].lado === x.lado) { t = E.tarjetasEquipo[i]; break; }
    if (!t) { t = { partido: x.partido, lado: x.lado, hoyos: new Array(18).fill(null) }; E.tarjetasEquipo.push(t); }
    if (x.salida !== undefined) { if (!t.salidas) t.salidas = new Array(18).fill(null); t.salidas[k] = x.salida || null; }
  } else {
    E.tarjetas = E.tarjetas || [];
    for (i = 0; i < E.tarjetas.length; i++)
      if (E.tarjetas[i].cancha === x.cancha && String(E.tarjetas[i].matricula) === String(x.matricula)) { t = E.tarjetas[i]; break; }
    if (!t) { t = { cancha: x.cancha, matricula: String(x.matricula), hoyos: new Array(18).fill(null) }; E.tarjetas.push(t); }
  }
  t.hoyos[k] = x.golpes == null ? null : x.golpes;
}
function aplicarOpsTest(S, ops) {
  var antes = E;
  E = S;
  try {
    ops.forEach(function (op) {
      try { if (op.g) ponerGolpe(op); else if (op.c) mutarTest(op.c, op.yo); } catch (e) {}
    });
  } finally { E = antes; }
  return S;
}
/* Rearma lo que se ve: lo confirmado + lo pendiente. Las fotos que quedaron
   solo en este dispositivo se conservan. */
function testRehacer() {
  if (!TC || !TC.estado) return;
  var fotos = {};
  ((E && E.jugadores) || []).forEach(function (j) { if (j.foto) fotos[j.matricula] = j.foto; });
  var S = aplicarOpsTest(clonar(TC.estado), TPEND);
  S.esTest = true;
  (S.jugadores || []).forEach(function (j) { if (fotos[j.matricula]) j.foto = fotos[j.matricula]; });
  if (S.canchas) S.canchas = ordenarCanchas(S.canchas);
  if (TEST) { E = S; guardarTest(); }
}
function testGuardarSync() { guardarLS('gtm-test-conf', TC); guardarLS('gtm-test-pend', TPEND); }
/* Un cambio hecho acá (ya aplicado sobre E): se guarda y se sube enseguida. */
function testCambio(op) {
  TPEND.push(op);
  guardarTest(); testGuardarSync();
  clearTimeout(tProx);
  tProx = setTimeout(testSubir, 250);
}
/* Lo que contestó el servidor: foto nueva (si hace falta) y los cambios en orden. */
function testRecibir(res) {
  if (res.snap) TC = { rev: res.snapRev, estado: res.snap };
  if (!TC) return false;
  var antes = TC.rev;
  (res.ops || []).forEach(function (x) {
    if (x.r <= TC.rev) return;
    aplicarOpsTest(TC.estado, [x.op]);
    TC.rev = x.r;
  });
  testGuardarSync();
  testRehacer();
  // la lista de cambios creció mucho: este dispositivo, que está al día, la resume
  if (res.largo > 300 && !TPEND.length && !tEnVuelo)
    pedir({ accion: 'testCompactar', rev: TC.rev, estado: TC.estado }).catch(function () {});
  return !!res.snap || TC.rev !== antes;
}
function testFallo(res) {
  var e = res && res.error;
  TSYNC = (e === 'accion_desconocida') ? 'local' : 'error';
  pintar();
}
/* Empieza un testeo nuevo PARA TODOS con el estado S (regenerar o escenario). */
function testNuevo(S) {
  if (!navigator.onLine) { TSYNC = 'error'; return; }
  var foto = sinFotos(S), hay = TPEND.length;
  tEnVuelo = true;
  pedir({ accion: 'testOps', snap: foto, ops: [] }).then(function (res) {
    tEnVuelo = false;
    if (!res || !res.ok) return testFallo(res);
    TC = { rev: res.rev, estado: foto };
    TPEND = TPEND.slice(hay);
    TSYNC = 'ok';
    testRecibir(res); pintar();
    if (TPEND.length) testSubir();
  }, function () { tEnVuelo = false; TSYNC = 'error'; pintar(); });
}
function testSubir() {
  if (!TEST || tEnVuelo || !navigator.onLine) return;
  if (!TC) return testTraer();
  if (!TPEND.length) return testTraer();
  var lote = TPEND.slice(0, 100);
  tEnVuelo = true;
  pedir({ accion: 'testOps', ops: lote, desde: TC.rev }).then(function (res) {
    tEnVuelo = false;
    if (res && res.ok) {
      TPEND = TPEND.slice(lote.length);
      TSYNC = 'ok';
      testRecibir(res); pintar();
      if (TPEND.length) testSubir();
    } else if (res && res.error === 'sin_testeo') {
      testNuevo(E);                               // el servidor no tiene testeo: arranca con el de acá
    } else if (res && res.error === 'testeo_lleno') {
      pedir({ accion: 'testCompactar', rev: TC.rev, estado: TC.estado })
        .then(function () { setTimeout(testSubir, 500); }, function () {});
    } else testFallo(res);
  }, function () { tEnVuelo = false; TSYNC = 'error'; pintar(); });
}
function testTraer() {
  if (!TEST || tEnVuelo || !navigator.onLine) return;
  if (TPEND.length && TC) return testSubir();
  tEnVuelo = true;
  pedir({ accion: 'testLeer', desde: TC ? TC.rev : -1 }).then(function (res) {
    tEnVuelo = false;
    if (!res || !res.ok) return testFallo(res);
    if (res.vacio) { TC = null; return testNuevo(E); }   // nadie empezó el testeo todavía: va el de acá
    TSYNC = 'ok';
    if (TPEND.length && !TC) TPEND = [];          // cambios sobre un testeo que no es el del servidor
    if (testRecibir(res)) pintar();
    if (TPEND.length) testSubir();
  }, function () { tEnVuelo = false; TSYNC = 'error'; pintar(); });
}

function entrarTest(regenerar) {
  if (!TEST) PROD = E;
  var guardado = regenerar ? null : leerLS('gtm-test-v82', null);
  E = guardado || aplicarEscenario(generarTest(), 'completa');
  guardarLS('gtm-test-v82', E);
  TEST = true; guardarLS('gtm-test-on', true);
  // Regenerar arranca un testeo nuevo para todos; si no, se trae el que ya está en el servidor.
  if (regenerar) { TPEND = []; testGuardarSync(); testNuevo(E); }
  else { testRehacer(); testTraer(); }
  arrancarReloj();
  UI.yoTest = (E.jugadores.filter(function (j) { return j.rol === 'admin'; })[0] || E.jugadores[0]).matricula;
  UI.cancha = E.canchas[0].id; UI.canchaLb = 'general'; UI.canchaRyder = 'general'; UI.lineas = {};
  UI.tab = 'cargar'; UI.hoyo = 0; UI.armando = null; UI.modoCarga = null;
  guardarUI(); pintar(); refrescarProd();
}
function salirTest() {
  TEST = false; guardarLS('gtm-test-on', false);
  E = PROD || leerLS(LS.est, null);
  UI.cancha = (E && E.canchas[0]) ? E.canchas[0].id : null;
  UI.canchaRyder = UI.cancha; UI.tab = 'posiciones';
  guardarUI(); pintar();
  if (SES && navigator.onLine) traerEstado().then(pintar, function () {});
}

function vistaRapida(ryder) {
  if (ryder) PR = PR_R || (PR_R = prNuevaRyder());
  else PR = PR_N || (PR_N = prNueva());
  if (PR.id) return prVistaJuego();
  // El botón 🏆 Ryder de arriba ahora lleva a la copa; la partida rápida Ryder se elige acá.
  var sel = '<div class="seg" role="group" style="margin-bottom:10px">' +
    '<button data-acc="rapida" aria-pressed="' + !ryder + '">Partida común</button>' +
    '<button data-acc="rapida-ryder" aria-pressed="' + !!ryder + '">Ryder rápida</button></div>';
  return sel + (ryder ? prVistaArmadoRyder() : prVistaArmado());
}

/* Nombre y handicap de cada uno. Se puede tocar antes de empezar y también
   durante la vuelta: el nombre nuevo se usa en todos lados y se manda a la planilla. */
function prEditorJugadores(armando) {
  var n = PR.jugadores.length;
  return PR.jugadores.map(function (j, i) {
    return '<div class="pr-jug">' +
      '<div class="campo"><label for="prn' + i + '">Jugador ' + (i + 1) + '</label>' +
      '<input id="prn' + i + '" type="text" autocomplete="off" value="' + esc(j.nombre) +
      '" data-acc="pr-nombre" data-v="' + i + '"></div>' +
      '<div class="campo"><label for="prh' + i + '">HCP</label>' +
      '<input id="prh' + i + '" type="text" inputmode="decimal" value="' + esc(j.hcp) +
      '" data-acc="pr-hcp" data-v="' + i + '"></div>' +
      (armando && n > 2 ? '<button class="btn fin peli" data-acc="pr-quitar" data-v="' + i + '" aria-label="Quitar">✕</button>'
                        : '<span></span>') +
      '</div>';
  }).join('');
}

function prVistaArmado() {
  var n = PR.jugadores.length;
  var h = '<div class="pila">' +
    nota('<div class="candado"><span>⚡</span><span><b>Partida rápida.</b> Una vuelta suelta, con quien sea y en cualquier cancha. ' +
    'Cargás los golpes una sola vez y salen todas las alternativas juntas.</span></div>') +

    '<section class="card"><div class="sec-tit"><h2>Jugadores</h2>' +
    '<span class="eyebrow">' + n + ' de 4</span></div>' +
    prEditorJugadores(true) +
    (n < 4 ? '<div class="acc"><button class="btn" data-acc="pr-agregar">+ Agregar jugador</button></div>' : '') +
    prQueSale() + '</section>' +

    '<section class="card"><div class="sec-tit"><h2>Cancha</h2></div>' +
    '<div class="grid2" style="grid-template-columns:1fr 1fr;gap:8px">' +
    CANCHAS_PR.map(function (c) {
      var tot = c.par.reduce(function (a, b) { return a + b; }, 0);
      return '<button class="pr-op" data-acc="pr-cancha" data-v="' + c.id + '" aria-pressed="' +
        (PR.cancha === c.id) + '">' + esc(c.nombre) +
        '<i>par ' + tot + '</i></button>';
    }).join('') + '</div>' +
    nota('<div class="candado"><span>⛳</span><span>Tarjeta oficial: par e índice de los 18 hoyos.</span></div>') +
    '</section>' +

    '<section class="card"><div class="sec-tit"><h2>Handicap del match</h2></div>' +
    prSelectorPct() +
    nota('<div class="candado"><span>⚖️</span><span>' + prTextoPct() + '</span></div>') + '</section>' +

    '<section class="card"><div class="sec-tit"><h2>Desempate del match</h2></div>' +
    '<div class="pr-eq" style="margin:0 14px 4px"><span>La segunda bola desempata</span>' +
    '<button class="a" data-acc="pr-segunda" data-v="1" aria-pressed="' + (PR.segunda !== false) + '">Sí</button>' +
    '<button class="r" data-acc="pr-segunda" data-v="0" aria-pressed="' + (PR.segunda === false) + '">No</button></div>' +
    nota('<div class="candado"><span>🎯</span><span>' + prTextoDesempate() + '</span></div>') + '</section>' +

    '<div class="acc"><button class="btn pri" data-acc="pr-empezar" style="flex:1;padding:13px">Empezar la partida</button></div>' +
    '<div class="acc" style="padding-top:0"><button class="btn fin" data-acc="pr-historial">Ver partidas anteriores</button></div>' +
    (PARTIDAS ? prHistorialHTML() : '') +
    '</div>';
  return h;
}

// Qué se va a calcular con los jugadores que hay anotados
function prQueSale() {
  var n = PR.jugadores.length, m = prParejas(n).length, s = prTrios(n).length;
  return nota('<div class="candado"><span>🧮</span><span>Con ' + n + ' jugadores salen <b>' + m + ' match' +
    (m > 1 ? 'es' : '') + '</b>' +
    (s ? ' y <b>' + s + ' sindicato' + (s > 1 ? 's' : '') + '</b>' : ' (el sindicato necesita tres)') +
    ', todo con los mismos golpes. No hay que elegir modalidad.</span></div>');
}

function prSelectorPct() {
  return '<div class="pr-pct"><span>Handicap de juego</span>' +
    ALLOWANCES.map(function (a) {
      return '<button data-acc="pr-pct" data-v="' + a[0] + '" aria-pressed="' +
        (Math.abs(prPct() - a[0]) < 0.001) + '">' + a[1] + '</button>';
    }).join('') + '</div>';
}
function prTextoPct() {
  var pct = prPct();
  return 'Anotá el <b>handicap de la tarjeta del día</b> (según el tee y el slope de la cancha). ' +
    'En cada match el más bajo va en 0 y los demás reciben el <b>' + Math.round(pct * 100) + '% de la diferencia</b>, redondeado, ' +
    'hoyo por hoyo según el índice.';
}

function prTextoDesempate() {
  if (PR.segunda === false) return 'Solo cuenta la mejor bola de cada lado. Si empatan, el hoyo se reparte.';
  return 'Si la mejor bola de cada lado empata, gana el hoyo el lado con la mejor <b>segunda</b> bola. ' +
    'Si la primera bola ya es mejor, ese lado ganó el hoyo y la segunda no se mira. ' +
    'En los match de a uno no hay segunda bola: el empate se reparte.';
}

function prVistaJuego() {
  var r = prTodo(), rr = PR.ryder ? prRyder() : null;
  var seg = '<div class="seg" role="group">' +
    '<button data-acc="pr-vista" data-v="hoyo" aria-pressed="' + (PR.vista !== 'vuelta') + '">Hoyo</button>' +
    '<button data-acc="pr-vista" data-v="vuelta" aria-pressed="' + (PR.vista === 'vuelta') + '">La vuelta</button></div>';
  var pie = (PR.motivoLocal
    ? '<div class="aviso"><span>📴</span><span><b>Esta vuelta está sólo en este celular.</b> ' +
      'La planilla no la pudo abrir porque ' + esc(PR.motivoLocal) + ' Jugá tranquilo: ' +
      'se guarda acá y la subís cuando se pueda.</span></div>' +
      '<div class="acc" style="padding-top:0"><button class="btn pri" data-acc="pr-subir">Subirla a la planilla</button></div>'
    : '') + (rr ? ryResumen(rr) + '<section class="card"><div class="sec-tit"><h2>Parejas</h2></div>' + prSelectorPareja() + '</section>'
                : prResumen(r)) +
    '<section class="card"><div class="sec-tit"><h2>Jugadores</h2>' +
    '<span class="eyebrow">nombre y hcp</span></div>' + prEditorJugadores(false) +
    nota('<div class="candado"><span>✏️</span><span>Cambiá un nombre y se actualiza en todos los match, ' +
    'en los sindicatos y en la planilla. El handicap también: se recalculan los hoyos ya cargados.</span></div>') + '</section>' +
    '<div class="acc"><button class="btn" data-acc="pr-guardar">Guardar en la planilla</button>' +
    '<button class="btn fin peli" data-acc="pr-cerrar">Terminar y salir</button></div>' +
    (PR.guardado ? '<div class="candado solo"><span>✅</span><span>Guardada a las ' + esc(PR.guardado) + '.</span></div>' : '');
  return '<div class="pila">' + seg +
    (PR.vista === 'vuelta' ? prVistaVuelta(r) : prVistaHoyo(r, rr)) + pie + '</div>';
}

/* La vuelta entera: los 18 hoyos de todos, con las marcas de siempre.
   Es el "cómo vengo jugando" de un vistazo. */
function prVistaVuelta(r) {
  var c = canchaPR(PR.cancha), neto = PR.vistaTc === 'neto', k;
  var h = '<div class="seg" role="group" style="margin-top:2px">' +
    '<button data-acc="pr-tc" data-v="bruto" aria-pressed="' + (!neto) + '">Bruto</button>' +
    '<button data-acc="pr-tc" data-v="neto" aria-pressed="' + neto + '">Neto</button></div>' +
    '<section class="card"><div class="sec-tit"><h2>La vuelta</h2>' +
    '<span class="eyebrow">' + esc(c.nombre) + '</span></div>' +
    '<div class="scroll"><table class="tc"><thead>';

  var enc = '<tr><th class="lbl">Hoyo</th>', fPar = '<tr><th class="lbl">Par</th>', fSi = '<tr><th class="lbl">HCP hoyo</th>';
  var pIda = 0, pVta = 0;
  for (k = 0; k < 18; k++) {
    var pv = Number(c.par[k]) || 4;
    enc += '<th>' + (k + 1) + '</th>';
    fPar += '<th>' + pv + '</th>';
    fSi += '<th>' + (Number(c.si[k]) || (k + 1)) + '</th>';
    if (k < 9) pIda += pv; else pVta += pv;
    if (k === 8) { enc += '<th class="tot">Ida</th>'; fPar += '<th class="tot">' + pIda + '</th>'; fSi += '<th class="tot"></th>'; }
  }
  enc += '<th class="tot">Vta</th><th class="tot">Tot</th><th class="tot">±</th></tr>';
  fPar += '<th class="tot">' + pVta + '</th><th class="tot">' + (pIda + pVta) + '</th><th class="tot"></th></tr>';
  fSi += '<th class="tot"></th><th class="tot"></th><th class="tot"></th></tr>';
  h += enc + fPar + fSi + '</thead><tbody>';

  PR.jugadores.forEach(function (j, x) {
    var ida = 0, vta = 0, tot = 0, vsPar = 0, jugados = 0;
    var fila = '<tr' + (PR.anoto === x ? ' class="yo"' : '') + '><td class="lbl">' +
      esc(nombreCorto(j.nombre)) + '</td>';
    for (var q = 0; q < 18; q++) {
      var par = Number(c.par[q]) || 4, val = '·', cls = '';
      var v = neto ? r.tabla[q][x] : j.hoyos[q];
      if (v != null) {
        val = v; jugados++;
        var ref = v - par;
        if (ref <= -2) cls = 'marca cc'; else if (ref === -1) cls = 'marca c';
        else if (ref === 1) cls = 'marca s'; else if (ref >= 2) cls = 'marca ss';
        if (q < 9) ida += v; else vta += v;
        tot += v; vsPar += ref;
      }
      fila += '<td>' + (cls ? '<span class="' + cls + '">' + val + '</span>' : val) + '</td>';
      if (q === 8) fila += '<td class="tot">' + (ida || '·') + '</td>';
    }
    h += fila + '<td class="tot">' + (vta || '·') + '</td><td class="tot">' + (tot || '·') + '</td>' +
      '<td class="tot">' + (jugados ? (vsPar > 0 ? '+' + vsPar : (vsPar === 0 ? 'E' : vsPar)) : '·') + '</td></tr>';
  });

  return h + '</tbody></table></div>' +
    nota('<div class="candado"><span>⛳</span><span>Círculo rojo: bajo par. Cuadrado azul: sobre par. ' +
    'Doble marco: eagle o doble bogey. La columna <b>±</b> es contra el par de los hoyos jugados.</span></div>') +
    '</section>';
}

function prVistaHoyo(r, rr) {
  var c = canchaPR(PR.cancha), i = Math.min(Math.max(PR.hoyo, 0), 17);
  var par = Number(c.par[i]) || 4, si = Number(c.si[i]) || (i + 1);
  var netos = r.tabla[i];
  var hechos = netos.filter(function (n) { return n != null; });
  var mejorNeto = hechos.length ? Math.min.apply(null, hechos) : null;

  var h = prSelectorAnoto() +
    '<section class="card"><div class="p-cab"><span class="eyebrow">' + esc(c.nombre) + '</span>' +
    '<span class="p-estado">' + (rr ? 'Ryder · 4 modalidades' : r.matches.length + ' match' + (r.matches.length > 1 ? 'es' : '') +
    (r.sindicatos.length ? ' · ' + r.sindicatos.length + ' sindicato' + (r.sindicatos.length > 1 ? 's' : '') : '')) +
    '</span></div>' +
    '<div class="hoyo" style="padding-bottom:8px"><div class="n">' + (i + 1) + '</div>' +
    '<div class="datos"><span class="pin">Par ' + par + '</span><span class="pin">HCP ' + si + '</span></div></div>' +

    PR.jugadores.filter(function (_, k) {
      return PR.anoto == null || PR.anoto === k;
    }).map(function (j) {
      var k = PR.jugadores.indexOf(j);
      var rec = prRecibe(k, i);
      var mejor = netos[k] != null && netos[k] === mejorNeto;
      return '<div class="pr-fila' + (mejor ? ' mejor' : '') + '">' +
        '<div class="pr-quien"><b' + (PR.ryder ? ' class="' + (ryLados().a.indexOf(k) >= 0 ? 'txt-rojo' : 'txt-azul') + '"' : '') + '>' +
        esc(nombreCorto(j.nombre)) + '</b>' +
        '<i>HCP ' + esc(j.hcp) + (rec ? ' · +' + rec + ' acá' : '') + '</i></div>' +
        '<button class="rd chico" data-acc="pr-menos" data-v="' + k + '">−</button>' +
        '<span class="pr-golpes' + (j.hoyos[i] == null ? ' sin' : '') + '">' + (j.hoyos[i] == null ? '–' : j.hoyos[i]) + '</span>' +
        '<button class="rd chico" data-acc="pr-mas" data-v="' + k + '">+</button>' +
        '<span class="pr-pts' + (mejor ? ' mejor' : '') + '">' +
        (netos[k] != null ? 'neto ' + netos[k] : '') + '</span>' +
        '</div>';
    }).join('') +

    (rr ? ryHoyoDetalle(rr, i) : prHoyoDetalle(r, i)) +

    '<div class="navh" style="margin:12px 14px"><button data-acc="pr-prev"' + (i === 0 ? ' disabled' : '') + '>← Hoyo ' + (i || 1) + '</button>' +
    '<button class="pri" data-acc="pr-next">' + (i === 17 ? 'Terminar' : 'Hoyo ' + (i + 2) + ' →') + '</button></div>' +
    '<div class="dots">' + c.par.map(function (_, k) {
      var lleno = PR.jugadores.some(function (j) { return j.hoyos[k] != null; });
      return '<button data-acc="pr-ir" data-v="' + k + '" class="' + (lleno ? 'hecho' : '') + '" aria-current="' + (k === i) + '">' + (k + 1) + '</button>';
    }).join('') + '</div></section>' +

    '';
  return h;
}

/* A quién estoy anotando: todos, o uno solo para que la pantalla quede limpia. */
function prSelectorAnoto() {
  if (PR.jugadores.length < 2) return '';
  return '<div class="pr-anoto"><span>Anoto</span>' +
    '<button data-acc="pr-anoto" data-v="" aria-pressed="' + (PR.anoto == null) + '">Todos</button>' +
    PR.jugadores.map(function (j, k) {
      return '<button data-acc="pr-anoto" data-v="' + k + '" aria-pressed="' + (PR.anoto === k) + '">' +
        esc(nombreCorto(j.nombre)) + '</button>';
    }).join('') + '</div>';
}

/* Cómo quedó ESTE hoyo: quién ganó cada match y cuántos puntos se llevó
   cada uno en cada sindicato. */
function prHoyoDetalle(r, i) {
  var elegidos = prHayElegidos(r);
  var h = '<div class="pr-hm"><h4>Este hoyo · match' +
    (elegidos ? '' : ' <b>· tocá el que jugás</b>') + '</h4>' + prElegidos(r.matches, claveMatch).map(function (m) {
    var hh = m.hoyos[i];
    var res = hh.gana === null ? '–'
      : (hh.gana === '' ? 'se reparte'
      : prNombresLado(hh.gana === 'a' ? m.ladoA : m.ladoB) + (hh.por === 'segunda' ? ' · 2ª bola' : ''));
    var cifras = (hh.a == null || hh.b == null) ? '' : hh.a + '–' + hh.b;
    return '<button type="button" class="hm-fila' + marcaDestacado(claveMatch(m)) + '">' +
      '<span class="hm-tic"></span>' +
      '<span class="hm-quien">' + esc(prNombresLado(m.ladoA) + ' vs ' + prNombresLado(m.ladoB)) + '</span>' +
      '<b>' + (cifras ? '<i>' + cifras + ' netos</i>' : '') + esc(res) + '</b></button>';
  }).join('');

  if (r.sindicatos.length) {
    h += '<h4>Este hoyo · sindicato</h4>' + prElegidos(r.sindicatos, claveSind).map(function (s) {
      var netos = s.trio.map(function (k) { return r.tabla[i][k]; });
      var falta = netos.some(function (n) { return n == null; });
      var pts = falta ? null : puntosSindicato(netos);
      return '<button type="button" class="hm-fila' + marcaDestacado(claveSind(s)) + '">' +
        '<span class="hm-tic"></span>' +
        '<span class="hm-quien">' + esc(s.trio.map(function (k) {
          return nombreCorto(PR.jugadores[k].nombre);
        }).join(' · ')) + '</span>' +
        '<b>' + (pts ? pts.join(' · ') : '–') + '</b></button>';
    }).join('');
  }
  var ver = botonVerTodos(r);
  return h + (ver ? '<div class="hm-ver">' + ver + '</div>' : '') + '</div>';
}

/* Hoyo por hoyo del match elegido: la mejor bola NETA de cada lado y cómo va.
   Es para poder discutirlo con el número delante. */
function prTiraMatch(m) {
  var ultimo = 0, k;
  for (k = 0; k < 18; k++) {
    if (PR.jugadores.some(function (j) { return j.hoyos[k] != null; })) ultimo = k + 1;
  }
  var h = '';
  if (m.jugados < ultimo) {
    h += '<div class="aviso" style="margin:2px 14px 10px"><span>⚠️</span><span>El match cuenta hasta el hoyo <b>' +
      m.jugados + '</b> porque falta un golpe en el hoyo <b>' + (m.jugados + 1) + '</b>. ' +
      'El match play se resuelve hoyo por hoyo, así que se frena en el primero incompleto ' +
      'aunque más adelante haya golpes cargados.</span></div>';
  }
  if (!m.jugados) return h;

  h += '<div class="scroll" style="margin:0 14px 12px"><table class="tc"><thead><tr><th class="lbl">Hoyo</th>';
  for (k = 0; k < m.jugados; k++) h += '<th>' + (k + 1) + '</th>';
  h += '</tr></thead><tbody>';
  [[prNombresLado(m.ladoA), 'a'], [prNombresLado(m.ladoB), 'b']].forEach(function (f) {
    h += '<tr><td class="lbl">' + esc(f[0]) + '</td>';
    for (k = 0; k < m.jugados; k++) {
      var v = m.hoyos[k][f[1]], gana = m.hoyos[k].gana === f[1];
      h += '<td>' + (v == null ? '·' : (gana ? '<span class="marca c">' + v + (m.hoyos[k].por === 'segunda' ? '*' : '') + '</span>' : v)) + '</td>';
    }
    h += '</tr>';
  });
  h += '<tr><td class="lbl">Va</td>';
  var arr = 0;
  for (k = 0; k < m.jugados; k++) {
    var g = m.hoyos[k].gana;
    if (g === 'a') arr++; else if (g === 'b') arr--;
    h += '<td class="tot">' + (arr === 0 ? 'AS' : (arr > 0 ? '+' + arr : arr)) + '</td>';
  }
  h += '</tr></tbody></table></div>' +
    nota('<div class="candado"><span>🔎</span><span>Son las <b>mejores bolas netas</b> de cada lado, ya con los golpes ' +
    'de handicap descontados. El círculo marca quién ganó el hoyo. <b>Va</b> es cómo va ' +
    esc(prNombresLado(m.ladoA)) + ': positivo es arriba.</span></div>');
  return h;
}

function prResumen(r) {
  var h = '<section class="card"><div class="sec-tit"><h2>Tarjeta</h2>' +
    '<span class="eyebrow">' + (r.jugados || 0) + ' hoyos</span></div>';
  PR.jugadores.forEach(function (j, k) {
    var dif = golpesPR(k, todosPR());
    h += '<div class="jug"><span class="av">' + esc(inicial({ nombre: j.nombre })) + '</span>' +
      '<span><span class="lb-nom">' + esc(j.nombre) + '</span>' +
      '<span class="lb-meta">HCP ' + esc(j.hcp) + ' · ' +
      (dif ? 'recibe ' + dif + ' golpe' + (dif > 1 ? 's' : '') : 'scratch') + '</span></span>' +
      '<span class="lb-val"><b>' + (r.bruto[k] || '–') + '</b><span>neto ' + (r.neto[k] || '–') + '</span></span></div>';
  });
  h += (prTodosIgual()
    ? '<div class="aviso" style="margin:12px 14px"><span>⚠️</span><span>Todos tienen el <b>mismo handicap</b>, ' +
      'así que no hay golpes de diferencia y el neto es igual al bruto. Si eso no es lo que querés, ' +
      'cargá los handicaps reales abajo, en <b>Jugadores</b>.</span></div>'
    : nota('<div class="candado"><span>⚖️</span><span>' + prTextoPct() +
      ' El mismo reparto vale para el match y para los sindicatos.</span></div>')) + '</section>';

  var ms = prElegidos(r.matches, claveMatch);
  h += '<section class="card"><div class="sec-tit"><h2>Match</h2>' +
    '<span class="eyebrow">' + (ms.length < r.matches.length ? ms.length + ' de ' + r.matches.length : r.matches.length) +
    '</span>' + botonVerTodos(r) + '</div>';
  ms.forEach(function (m) {
    h += '<button type="button" class="pr-res' + marcaDestacado(claveMatch(m)) + '">' +
      '<span class="hm-tic"></span><span><span class="pr-vs">' + esc(prNombresLado(m.ladoA)) +
      ' <i>vs</i> ' + esc(prNombresLado(m.ladoB)) + '</span><b>' + esc(m.texto) + '</b></span></button>';
    if (esDestacado(claveMatch(m))) h += prTiraMatch(m);
  });
  h += (prTodosIgual()
    ? '<div class="aviso" style="margin:12px 14px"><span>⚠️</span><span>El match se juega con los netos, pero ' +
      'todos tienen el <b>mismo handicap</b>: no hay golpes de diferencia. Cargá los handicaps reales en ' +
      '<b>Jugadores</b>, acá abajo.</span></div>'
    : nota('<div class="candado"><span>⚖️</span><span>Los match se deciden con la <b>mejor bola neta</b> de cada lado. ' +
      'En cada hoyo ves los dos netos con los que se resolvió.</span></div>')) +
    nota('<div class="candado"><span>👆</span><span>Tocá el match que estés jugando: queda en <b>azul</b> ' +
    'y el resto se esconde, acá y en cada hoyo. Volvés a tocarlo y se suelta.</span></div>') +
    prSelectorPct() +
    nota('<div class="candado"><span>⚖️</span><span>' + prTextoPct() + '</span></div>') +
    '<div class="pr-eq" style="margin:10px 14px 4px"><span>La segunda bola desempata</span>' +
    '<button class="a" data-acc="pr-segunda" data-v="1" aria-pressed="' + (PR.segunda !== false) + '">Sí</button>' +
    '<button class="r" data-acc="pr-segunda" data-v="0" aria-pressed="' + (PR.segunda === false) + '">No</button></div>' +
    nota('<div class="candado"><span>🎯</span><span>' + prTextoDesempate() + '</span></div>') + '</section>';

  if (r.sindicatos.length) {
    var ss = prElegidos(r.sindicatos, claveSind);
    h += '<section class="card"><div class="sec-tit"><h2>Sindicato</h2>' +
      '<span class="eyebrow">' + (ss.length < r.sindicatos.length ? ss.length + ' de ' + r.sindicatos.length : r.sindicatos.length) +
      '</span>' + botonVerTodos(r) + '</div>';
    ss.forEach(function (s) {
      h += '<button type="button" class="pr-res' + marcaDestacado(claveSind(s)) + '">' +
        '<span class="hm-tic"></span><span><span class="pr-vs">' + esc(s.trio.map(function (k, x) {
          return nombreCorto(PR.jugadores[k].nombre) + ' ' + s.puntos[x];
        }).join(' · ')) + '</span><b>' + esc(s.texto) + '</b></span></button>';
    });
    h += nota('<div class="candado"><span>🧮</span><span>Seis puntos por hoyo: <b>4-2-0</b> si salen distintos, ' +
      '<b>4-1-1</b> si uno gana solo, <b>3-3-0</b> si empatan arriba y <b>2-2-2</b> si empatan los tres.</span></div>') + '</section>';
  }
  return h;
}


function prHistorialHTML() {
  if (!PARTIDAS || !PARTIDAS.length) return '<div class="candado solo"><span>📁</span><span>Todavía no hay partidas guardadas.</span></div>';
  var h = '<section class="card"><div class="sec-tit"><h2>Partidas anteriores</h2>' +
    '<span class="eyebrow">' + PARTIDAS.length + '</span></div>';
  PARTIDAS.forEach(function (p) {
    h += '<div class="jug"><span class="av">⛳</span>' +
      '<span><span class="lb-nom">' + esc(p.cancha) + '</span>' +
      '<span class="lb-meta">' + esc(String(p.fecha).slice(0, 10)) + ' · ' + esc(p.modalidad) + ' · ' + esc(p.jugadores) + '</span></span>' +
      '<span class="eyebrow">' + esc(p.resultado || '') + '</span></div>';
  });
  return h + '</section>';
}

/* Reiniciar a cero (Andres, 20/11): para probar la app todos juntos como si se jugara
   de verdad y después dejarla limpia. Por cancha se borran los golpes y las salidas
   (las líneas quedan armadas); "Todo a cero" borra además las líneas de las 4 canchas.
   Perfiles, fotos, handicaps y equipos no se tocan. En testeo es solo en este celular;
   fuera del testeo lo puede hacer cualquiera con sesión y lo ven todos. */
function panelReinicio() {
  var real = !TEST;
  if (real && !yo()) return '';
  return '<section class="card"><div class="sec-tit"><h2>Reiniciar a cero</h2><span class="eyebrow">' + (real ? 'datos reales' : 'solo este celular') + '</span></div>' +
    '<div class="reinicio">' + E.canchas.map(function (c) {
      return '<button class="btn" data-acc="reiniciar" data-v="' + esc(c.id) + '">↺ ' + esc(etiquetaCancha(c)) + '</button>';
    }).join('') + '<button class="btn fin peli" data-acc="reiniciar" data-v="todo">Todo a cero</button></div>' +
    nota('<div class="candado solo"><span>↺</span><span>Cada cancha borra los <b>golpes y las salidas</b> de esa cancha; las líneas quedan armadas. ' +
    '<b>Todo a cero</b> borra los golpes y también las líneas de las 4 canchas, como si no se hubiera empezado a jugar. ' +
    'No se tocan perfiles, fotos, handicaps ni equipos.' + (real ? ' Lo ven todos al instante.' : '') + '</span></div>') + '</section>';
}
function reiniciar(cid) {
  var todo = cid === 'todo', c = todo ? null : cancha(cid);
  var que = todo ? 'los golpes y las líneas de las 4 canchas' : 'los golpes de ' + (c ? etiquetaCancha(c) : cid);
  if (!confirm('Se borran ' + que + (TEST ? ' (solo en este celular)' : ', para todos') + '. ¿Seguimos?')) return;
  if (!TEST) {
    // lo que este celular tenía sin subir de esa cancha también se va: si no, se volvía a subir solo
    var ids = {};
    (E.partidos || []).forEach(function (m) { if (todo || m.cancha === cid) ids[m.id] = 1; });
    COLA = COLA.filter(function (x) { return !(x.partido ? ids[x.partido] : (todo || x.cancha === cid)); });
    guardarLS(LS.cola, COLA);
  }
  accionar({ accion: 'reiniciar', cancha: cid, lineas: todo });
}
function vistaTesteo() {
  var y = yo();
  var h = '<div class="pila">' +
    nota('<div class="candado"><span>🧪</span><span><b>Base de prueba.</b> Los 12 de la gira con su handicap, equipos del draft y líneas <b>ficticias</b> ' +
    '(capitanes Mati en Team USA y Sebas en Team Europe) y las 4 canchas jugadas con golpes inventados. Todo lo que toques acá queda en este celular: no viaja a la planilla ni lo ve nadie.</span></div>') +
    '<section class="card"><div class="sec-tit"><h2>Jugar como</h2>' +
    '<span class="eyebrow">' + E.jugadores.length + ' jugadores</span></div><div class="login-grid">' +
    E.jugadores.map(function (j) {
      return '<button data-acc="test-yo" data-v="' + j.matricula + '"' +
        (String(j.matricula) === String(UI.yoTest) ? ' style="border-color:var(--verde);box-shadow:inset 0 0 0 1px var(--verde)"' : '') +
        '>' + avatar(j) + '<span><span class="' + claseTxt(j).trim() + '">' + esc(j.nombre) + '</span>' +
        '<i>HCP ' + j.handicap + (j.rol === 'admin' ? ' · organizador' : '') + '</i></span></button>';
    }).join('') + '</div>' +
    nota('<div class="candado"><span>✏️</span><span>Elegís uno y con <b>Cargar</b> le cambiás los golpes hoyo por hoyo, ' +
    'para ver cómo se mueven las posiciones y los partidos.</span></div>') + '</section>' +
    '<section class="card"><div class="sec-tit"><h2>La base</h2></div>' +
    nota('<div class="candado" style="border-top:0"><span>📋</span><span>Acantilados y Miramar four-ball · Marayui scramble de a 3 · La Catedral individuales. ' +
    'Los partidos ya están armados por handicap y las tarjetas completas.</span></div>') +
    '<div class="acc"><button class="btn" data-acc="test-regenerar">Sortear todo de nuevo</button>' +
    '<button class="btn pri" data-acc="test-salir">Salir del testeo</button></div></section>' + panelReinicio() + '</div>';
  return h;
}

/* ============ match play ============ */
var FORMATOS = { foursomes: 'Foursomes', fourball: 'Four-ball', singles: 'Singles', scramble: 'Scramble de a 3' };
// Foursomes y scramble: cada lado juega una sola pelota, así que la tarjeta es del lado.
function unaPelota(fmt) { return fmt === 'foursomes' || fmt === 'scramble'; }
// El scramble se juega a 9 hoyos (los del 1 al 9). El resto, a 18.
function hoyosFmt(fmt) { return fmt === 'scramble' ? 9 : 18; }
function hoyosCancha(c) { return hoyosFmt(c && c.formato); }
/* Handicap de un equipo de scramble de a 3: 20% del más bajo, 15% del del medio
   y 10% del más alto (lo habitual en scramble de tres), y a la mitad porque son 9 hoyos. */
function hcpScramble(js) {
  var h = js.map(function (j) { return Number(j.handicap) || 0; }).sort(function (a, b) { return a - b; });
  var pct = [0.20, 0.15, 0.10];
  return h.reduce(function (s, x, k) { return s + x * (pct[k] != null ? pct[k] : 0.10); }, 0) / 2;
}
/* ============ scramble (Marayui) ============
   Medal play por equipo: neto = golpes de los 9 hoyos − handicap de juego del equipo.
   Cada partido de 3 contra 3 reparte PTS_SCRAMBLE puntos: se los lleva el equipo de menor neto; empate, mitad cada uno.
   El handicap del equipo lo fija el comité (el organizador lo carga en Ryder); mientras
   no lo cargue, la app usa la fórmula de hcpScramble. En cada hoyo se anota de quién
   fue la salida elegida: las salidas se reparten parejas, 3 de cada uno en los 9 hoyos. */
var PTS_SCRAMBLE = 0.75;      // puntos que reparte cada partido de scramble (Andres, 28/11; antes 2)
var SALIDAS_MIN = 2;          // al menos 2 salidas de cada jugador en los 9 hoyos (Andres, 28/11)
function fmtPts(n) { return String(Math.round(n * 1000) / 1000).replace('.', ','); }
// Salidas de cada jugador: los 9 hoyos repartidos parejos entre los 3 (3 y 3 y 3).
function salidasPorJugador(N, n) { return Math.min(SALIDAS_MIN, Math.floor(N / Math.max(1, n))); }
// tope de cada uno: lo que deja libre el mínimo de los otros (9 hoyos, 3 jugadores: hasta 5)
function topeSalidas(N, n) { n = Math.max(1, n); return N - salidasPorJugador(N, n) * (n - 1); }
function r1(n) { return Math.round(n * 10) / 10; }
function fmtNum(n) { return String(r1(n)).replace('.', ','); }
function tarjetaEquipoObj(pid, lado, crear) {
  E.tarjetasEquipo = E.tarjetasEquipo || [];
  for (var i = 0; i < E.tarjetasEquipo.length; i++)
    if (E.tarjetasEquipo[i].partido === pid && E.tarjetasEquipo[i].lado === lado) return E.tarjetasEquipo[i];
  if (!crear) return null;
  var t = { partido: pid, lado: lado, hoyos: new Array(18).fill(null), salidas: new Array(18).fill(null) };
  E.tarjetasEquipo.push(t);
  return t;
}
function salidasEquipo(pid, lado) { var t = tarjetaEquipoObj(pid, lado, false); return (t && t.salidas) || []; }
function hcpEquipo(m, lado) {
  var v = m[lado === 'usa' ? 'hcpUsa' : 'hcpEur'];
  if (v !== null && v !== undefined && v !== '' && !isNaN(Number(v))) return { valor: Number(v), comite: true };
  return { valor: r1(hcpScramble(m[lado].map(jugador).filter(Boolean))), comite: false };
}
// Iniciales para anotar la salida: la primera letra, o dos si se repite en el trío.
function inicialesTrio(js) {
  var r = {};
  js.forEach(function (j) {
    var n = String(j.nombre || '?').trim().toUpperCase(), uno = n.charAt(0);
    var rep = js.filter(function (x) { return String(x.nombre || '?').trim().toUpperCase().charAt(0) === uno; }).length > 1;
    r[j.matricula] = rep ? n.slice(0, 2) : uno;
  });
  return r;
}
function estadoLadoScramble(m, lado) {
  var c = cancha(m.cancha), N = hoyosFmt('scramble');
  var t = tarjetaEquipo(m.id, lado), sal = salidasEquipo(m.id, lado);
  var js = m[lado].map(jugador).filter(Boolean);
  var r = { lado: lado, js: js, ini: inicialesTrio(js), thru: 0, bruto: 0, parJug: 0, hcp: hcpEquipo(m, lado),
            cuenta: {}, conSalida: 0 };
  js.forEach(function (j) { r.cuenta[j.matricula] = 0; });
  for (var i = 0; i < N; i++) {
    if (t[i] != null) { r.thru++; r.bruto += t[i]; r.parJug += Number(c && c.par[i]) || 4; }
    if (sal[i] && r.cuenta[sal[i]] != null) { r.cuenta[sal[i]]++; r.conSalida++; }
  }
  r.completo = r.thru === N;
  r.neto = r.completo ? r1(r.bruto - r.hcp.valor) : null;
  // neto contra el par, prorrateando el handicap en los hoyos jugados: sirve para ver quién va arriba
  r.proy = r.thru ? (r.bruto - r.parJug) - r.hcp.valor * r.thru / N : null;
  var min = salidasPorJugador(N, js.length);
  r.min = min;
  r.tope = topeSalidas(N, js.length);      // nadie puede pasarse de su cupo
  r.faltan = js.map(function (j) { return { j: j, n: Math.max(0, min - r.cuenta[j.matricula]) }; })
    .filter(function (x) { return x.n > 0; });
  r.totalFaltan = r.faltan.reduce(function (s, x) { return s + x.n; }, 0);
  r.libres = N - r.conSalida;
  r.cumple = r.totalFaltan === 0;
  r.imposible = r.totalFaltan > r.libres;
  return r;
}
function calcScramble(m, usa, eur) {
  var N = hoyosFmt('scramble'), su = estadoLadoScramble(m, 'usa'), se = estadoLadoScramble(m, 'eur');
  var hu = tarjetaEquipo(m.id, 'usa'), he = tarjetaEquipo(m.id, 'eur'), hoyos = [], i;
  for (i = 0; i < N; i++) hoyos.push({ i: i, usa: hu[i] == null ? null : hu[i], eur: he[i] == null ? null : he[i], gana: null });
  var r = { m: m, fmt: 'scramble', medal: true, n: N, valor: PTS_SCRAMBLE, hoyos: hoyos, su: su, se: se, usa: usa, eur: eur,
            jugados: Math.max(su.thru, se.thru), cerradoEn: 0, cerrado: false, ganador: null,
            puntoUsa: 0, puntoEur: 0, arriba: 0, lider: null };
  r.restan = N - r.jugados;
  if (!r.jugados) { r.texto = 'sin empezar'; r.badge = '–'; r.sub = ''; return r; }
  var dif = 0;
  // Penalidad: el equipo que no cumple el mínimo de salidas pierde el match.
  // Si no lo cumplen los dos, se define por neto como siempre.
  var pierdeU = su.imposible || (su.completo && !su.cumple), pierdeE = se.imposible || (se.completo && !se.cumple);
  r.penalizado = pierdeU !== pierdeE ? (pierdeU ? 'usa' : 'eur') : null;
  if (r.penalizado && (su.completo && se.completo)) {
    r.cerrado = true;
    r.ganador = r.penalizado === 'usa' ? 'eur' : 'usa';
    r[r.ganador === 'usa' ? 'puntoUsa' : 'puntoEur'] = PTS_SCRAMBLE;
    r.arriba = r.ganador === 'usa' ? 1 : -1; r.lider = r.ganador;
    r.badge = 'Salidas'; r.sub = 'final'; r.texto = 'por falta de salidas';
    return r;
  }
  if (r.penalizado) {
    r.arriba = r.penalizado === 'usa' ? -1 : 1; r.lider = r.penalizado === 'usa' ? 'eur' : 'usa';
    r.badge = 'Salidas'; r.sub = 'hoyo ' + r.jugados; r.texto = 'falta de salidas';
    return r;
  }
  if (su.completo && se.completo) {
    r.cerrado = true;
    dif = r1(se.neto - su.neto);
    if (dif > 0) { r.ganador = 'usa'; r.puntoUsa = PTS_SCRAMBLE; }
    else if (dif < 0) { r.ganador = 'eur'; r.puntoEur = PTS_SCRAMBLE; }
    else { r.puntoUsa = PTS_SCRAMBLE / 2; r.puntoEur = PTS_SCRAMBLE / 2; }
    r.sub = 'final';
  } else {
    // en vivo: los dos tríos salen juntos, se comparan los hoyos que ya tienen los dos
    var comunes = 0;
    for (i = 0; i < N; i++) if (hu[i] != null && he[i] != null) { dif += he[i] - hu[i]; comunes++; }
    if (comunes) dif = r1(dif + (se.hcp.valor - su.hcp.valor) * comunes / N);
    else if (su.proy != null && se.proy != null) dif = r1(se.proy - su.proy);
    r.comunes = comunes;
    r.sub = 'hoyo ' + r.jugados;
  }
  r.arriba = dif;
  r.lider = dif > 0 ? 'usa' : (dif < 0 ? 'eur' : null);
  r.badge = dif === 0 ? 'AS' : fmtNum(Math.abs(dif)) + ' g';
  r.texto = r.cerrado ? (dif === 0 ? 'empatado' : 'por ' + fmtNum(Math.abs(dif)) + ' golpes')
                      : (dif === 0 ? 'iguales' : fmtNum(Math.abs(dif)) + ' golpes arriba');
  return r;
}

/* Golpes que recibe cada lado, hoyo por hoyo, cuando juegan una sola pelota.
   El lado de menor handicap va scratch; el otro recibe la diferencia en los hoyos
   de menor índice de los que se juegan. */
function golpesUnaPelota(m) {
  var c = cancha(m.cancha), fmt = fmtDe(m, c);
  var n = hoyosFmt(fmt), r = { usa: [], eur: [], n: n, hcpUsa: 0, hcpEur: 0, dif: 0 };
  var usa = m.usa.map(jugador).filter(Boolean), eur = m.eur.map(jugador).filter(Boolean);
  var i;
  for (i = 0; i < n; i++) { r.usa.push(0); r.eur.push(0); }
  if (!c || !usa.length || !eur.length) return r;
  if (fmt === 'scramble') { r.hcpUsa = hcpScramble(usa); r.hcpEur = hcpScramble(eur); }
  else {
    r.hcpUsa = usa.reduce(function (s, j) { return s + ph(j); }, 0) / usa.length;
    r.hcpEur = eur.reduce(function (s, j) { return s + ph(j); }, 0) / eur.length;
  }
  r.dif = Math.round(Math.abs(r.hcpUsa - r.hcpEur));
  var recibe = r.hcpUsa > r.hcpEur ? 'usa' : 'eur';
  var sis = []; for (i = 0; i < n; i++) sis.push({ i: i, si: Number(c.si[i]) || (i + 1) });
  if (n === 18) { for (i = 0; i < n; i++) r[recibe][i] = golpesDif(r.dif, sis[i].si); }
  else {
    sis.slice().sort(function (a, b) { return a.si - b.si; }).forEach(function (x, rango) {
      r[recibe][x.i] = Math.floor(r.dif / n) + (rango < r.dif % n ? 1 : 0);
    });
  }
  return r;
}
// Handicap de juego del match: el 85% de la casa. El Medal Neto no se toca:
// ese sigue con el handicap completo, que es lo que corresponde en medal.
function ph(j) { return hcpDeJuego(j && j.handicap, ALLOWANCE); }
/* Handicap de cancha del día (el que da la tarjeta del club, ajustado por slope). Se carga
   por cancha y jugador; si no está, vale el handicap del perfil. */
function hcpCancha(cid, j) {
  var o = E.hcpCancha && E.hcpCancha[cid], v = o && o[String(j.matricula)];
  if (v != null && v !== '') return Number(v);
  var n = numeroHcp(j.handicap); return n == null ? 0 : n;
}
function hcpCanchaCargado(cid, j) { var o = E.hcpCancha && E.hcpCancha[cid]; return !!o && o[String(j.matricula)] != null; }
/* Golpes de match (four-ball e individuales, regla WHS que pasó Andres el 20/11): el de
   menor handicap de cancha del partido juega en 0 y los demás reciben el 85% de la
   diferencia, redondeado al entero más cercano. Caen en los hoyos de menor índice. */
function golpesMatch(cid, j, todos) {
  var b = Math.min.apply(null, todos.map(function (x) { return hcpCancha(cid, x); }));
  return Math.round(ALLOWANCE * (hcpCancha(cid, j) - b) + 1e-9);
}
// Golpes que recibe quien tiene 'diff' de diferencia, en el hoyo de índice si
function golpesDif(diff, si) {
  if (diff <= 0) return 0;
  return Math.floor(diff / 18) + (si <= (diff % 18) ? 1 : 0);
}
function partidosDe(cid) {
  return (E.partidos || []).filter(function (m) { return m.cancha === cid; })
    .map(function (m, k) { return { m: m, n: numPartido(m, k) }; })
    .sort(function (a, b) { return a.n - b.n; }).map(function (x) { return x.m; });
}
function tarjetaEquipo(pid, lado) {
  var t = (E.tarjetasEquipo || []).filter(function (x) { return x.partido === pid && x.lado === lado; })[0];
  return t ? t.hoyos : [];
}
function partidoDe(cid, mat) {
  var ms = partidosDe(cid);
  for (var i = 0; i < ms.length; i++)
    if (ms[i].usa.indexOf(String(mat)) >= 0 || ms[i].eur.indexOf(String(mat)) >= 0) return ms[i];
  return null;
}
function ladoDe(m, mat) { return m.usa.indexOf(String(mat)) >= 0 ? 'usa' : (m.eur.indexOf(String(mat)) >= 0 ? 'eur' : null); }

/**
 * Devuelve el estado del partido hoyo por hoyo y el resultado.
 * Handicap: diferencia al 100% — el bando de menor handicap juega scratch
 * y el otro recibe la diferencia en los hoyos de menor índice.
 */
function calcularPartido(m) {
  var c = cancha(m.cancha);
  if (!c) return null;
  var fmt = fmtDe(m, c);
  var usa = m.usa.map(jugador).filter(Boolean), eur = m.eur.map(jugador).filter(Boolean);
  if (!usa.length || !eur.length) return null;
  if (fmt === 'scramble') return calcScramble(m, usa, eur);

  var hoyos = [], i, N = hoyosFmt(fmt);
  if (unaPelota(fmt)) {
    var hu = tarjetaEquipo(m.id, 'usa'), he = tarjetaEquipo(m.id, 'eur'), gp = golpesUnaPelota(m);
    for (i = 0; i < N; i++) {
      var gu = hu[i], ge = he[i];
      if (gu == null || ge == null) { hoyos.push({ i: i, usa: null, eur: null, gana: null }); continue; }
      var nu = gu - gp.usa[i], ne = ge - gp.eur[i];
      hoyos.push({ i: i, usa: nu, eur: ne, gU: gu, gE: ge, gana: nu < ne ? 'usa' : (ne < nu ? 'eur' : null) });
    }
  } else {
    var todos = usa.concat(eur);
    var gm = {}; todos.forEach(function (j) { gm[j.matricula] = golpesMatch(c.id, j, todos); });
    for (i = 0; i < 18; i++) {
      var idx = Number(c.si[i]) || (i + 1);
      // Se anota el gross de cada uno; el golpe de handicap (85%) lo pone la app.
      // Four-ball (Andres, 26/11): primero se comparan las mejores bolas netas; si
      // empatan, desempata la segunda bola (la peor neta de cada pareja). Si también
      // empatan, hoyo empatado. Como el que levanta se anota con 10, el hoyo cuenta
      // recién cuando están los golpes de todos los del partido.
      var lado = function (equipo) {
        var bs = [];
        equipo.forEach(function (j) {
          var g = hoyosDe(c.id, j.matricula)[i];
          if (g == null) return;
          bs.push({ neto: g - golpesDif(gm[j.matricula], idx), gross: g });
        });
        bs.sort(function (p, q) { return p.neto - q.neto || p.gross - q.gross; });
        if (bs.length < equipo.length) bs = [];      // falta cargar a alguien: el hoyo todavía no cuenta
        return { neto: bs.length ? bs[0].neto : null, gross: bs.length ? bs[0].gross : null,
                 neto2: bs.length > 1 ? bs[1].neto : null, gross2: bs.length > 1 ? bs[1].gross : null, n: equipo.length };
      };
      var la = lado(usa), lb = lado(eur), a = la.neto, b = lb.neto, gana = null, por = '';
      if (a != null && b != null) {
        if (a !== b) { gana = a < b ? 'usa' : 'eur'; por = 'primera'; }
        else if (la.n > 1 && lb.n > 1) {
          var a2 = la.neto2, b2 = lb.neto2;
          if (a2 != null && (b2 == null || a2 < b2)) { gana = 'usa'; por = 'segunda'; }
          else if (b2 != null && (a2 == null || b2 < a2)) { gana = 'eur'; por = 'segunda'; }
        }
      }
      hoyos.push({ i: i, usa: a, eur: b, gU: la.gross, gE: lb.gross, usa2: la.neto2, eur2: lb.neto2,
        gU2: la.gross2, gE2: lb.gross2, gana: gana, por: por });
    }
  }

  // Match play de verdad: se recorren los hoyos en orden y el partido se cierra
  // en cuanto la ventaja es mayor que los hoyos que quedan. Lo que se juegue
  // después (habitual entre amigos) no cuenta.
  var arriba = 0, jugados = 0, cerradoEn = 0, k;
  for (k = 0; k < N; k++) {
    if (hoyos[k].usa == null || hoyos[k].eur == null) break;
    jugados++;
    if (hoyos[k].gana === 'usa') arriba++; else if (hoyos[k].gana === 'eur') arriba--;
    if (Math.abs(arriba) > N - jugados) { cerradoEn = jugados; break; }
  }
  var restan = N - jugados, dif2 = Math.abs(arriba);
  var r = { m: m, fmt: fmt, n: N, hoyos: hoyos, arriba: arriba, jugados: jugados, restan: restan,
            cerradoEn: cerradoEn, usa: usa, eur: eur, cerrado: false, ganador: null,
            puntoUsa: 0, puntoEur: 0 };

  r.lider = arriba > 0 ? 'usa' : (arriba < 0 ? 'eur' : null);
  if (jugados === 0) { r.texto = 'sin empezar'; r.badge = '–'; r.sub = ''; return r; }
  if (cerradoEn) {
    r.cerrado = true;
    r.ganador = arriba > 0 ? 'usa' : 'eur';
    r[arriba > 0 ? 'puntoUsa' : 'puntoEur'] = 1;
    r.texto = restan > 0 ? dif2 + '&' + restan : dif2 + ' arriba';
    r.badge = restan > 0 ? dif2 + '&' + restan : dif2 + 'UP';
    r.sub = 'final';
  } else if (jugados === N) {
    r.cerrado = true;
    r.puntoUsa = 0.5; r.puntoEur = 0.5;
    r.texto = 'empatado';
    r.badge = 'AS'; r.sub = 'final';
  } else {
    r.texto = arriba === 0 ? 'iguales · hoyo ' + jugados
      : dif2 + ' arriba ' + (arriba > 0 ? 'USA' : 'EUR') + ' · hoyo ' + jugados;
    r.badge = arriba === 0 ? 'AS' : dif2 + 'UP';
    r.sub = jugados;
  }
  return r;
}
/* Stableford por equipo (llamada del 18/11): se suman los puntos Stableford de los 6
   de cada equipo en las canchas del individual (Acantilados, Miramar y La Catedral).
   El que más suma se lleva PTS_STABLEFORD puntos de la Ryder; empate, mitad cada uno.
   Queda definido cuando los 12 terminaron las tres canchas; antes, va como proyectado. */
var PTS_STABLEFORD = 3;
// El que ya no suma Stableford levanta y se le anotan 10 golpes (Andres, 26/11): 0 puntos.
var LEVANTO = 10;
function stablefordEquipos() {
  var cs = canchasIndividual(), r = { usa: 0, eur: 0, empezado: false, cerrado: cs.length > 0, n: 0 };
  acumulado('general').forEach(function (a) {
    var eq = a.jug.equipo;
    if (eq !== 'rojo' && eq !== 'azul') return;
    r.n++;
    if (a.thru > 0) r.empezado = true;
    if (a.thru < 18 * cs.length) r.cerrado = false;
    r[eq === 'rojo' ? 'usa' : 'eur'] += a.pts;
  });
  if (!r.n) r.cerrado = false;
  return r;
}
/* Contador general de Stableford (Andres, 26/11): el total de cada equipo en grande,
   quién va arriba y por cuánto, y lo que sumó cada uno de los seis. */
function contadorStableford(st) {
  var dif = Math.abs(st.usa - st.eur), lider = st.usa > st.eur ? 'rojo' : (st.eur > st.usa ? 'azul' : null);
  var estado = st.cerrado ? 'terminado' : (st.empezado ? 'en juego' : 'sin empezar');
  var frase = !st.empezado ? 'Todavía no hay golpes cargados'
    : (!lider ? 'Van iguales' : nombreEquipo(lider) + ' +' + dif + (st.cerrado ? ' · se lleva los ' : ' · se llevaría los ') + PTS_STABLEFORD + ' puntos');
  var lista = acumulado('general').filter(function (a) { return a.jug.equipo === 'rojo' || a.jug.equipo === 'azul'; });
  var col = function (eq) {
    var ls = lista.filter(function (a) { return a.jug.equipo === eq; }).sort(function (a, b) { return b.pts - a.pts || b.thru - a.thru; });
    return '<div class="stb-col"><h3 class="' + (eq === 'rojo' ? 'txt-rojo' : 'txt-azul') + '">' + esc(nombreEquipo(eq)) + '</h3>' +
      ls.map(function (a) {
        return '<div class="stb-fila"><span>' + esc(nombreCorto(a.jug.nombre)) + '<i>' + (a.thru ? a.thru + ' hoyos' : 'sin jugar') + '</i></span><b>' + a.pts + '</b></div>';
      }).join('') + '</div>';
  };
  return '<section class="card"><div class="sec-tit"><h2>Stableford por equipo</h2><span class="eyebrow">' + PTS_STABLEFORD + ' pts en juego · ' + estado + '</span></div>' +
    '<div class="stb-total"><div class="txt-rojo"><b>' + st.usa + '</b><span>' + esc(nombreEquipo('rojo')) + '</span></div>' +
    '<div class="stb-vs">–</div>' +
    '<div class="txt-azul"><b>' + st.eur + '</b><span>' + esc(nombreEquipo('azul')) + '</span></div></div>' +
    '<p class="stb-frase' + (lider ? (lider === 'rojo' ? ' txt-rojo' : ' txt-azul') : '') + '">' + esc(frase) + '</p>' +
    '<div class="stb-cols">' + col('rojo') + col('azul') + '</div>' +
    nota('<div class="candado solo"><span>➕</span><span>Suma de los puntos Stableford de los seis de cada equipo en Acantilados, Miramar y La Catedral, ' +
    'con el handicap de cancha completo. El que levanta se anota con <b>10</b> y no suma. El equipo que más suma se lleva <b>' + PTS_STABLEFORD +
    ' puntos</b> de la Ryder (empate, mitad cada uno). Se define cuando terminan todos.</span></div>') + '</section>';
}
/* Marayui no cuenta para la Ryder (Andres, 28/11 a la noche): los datos y las
   tarjetas quedan, y su cancha muestra su propio resultado, pero no suma al total. */
var NO_CUENTA_RYDER = { marayui: true };
function cuentaRyder(cid) { return !NO_CUENTA_RYDER[cid]; }
function marcadorRyder(cid) {
  var ms = (cid === 'general') ? (E.partidos || []).filter(function (m) { return cuentaRyder(m.cancha); }) : partidosDe(cid);
  var r = { usa: 0, eur: 0, provUsa: 0, provEur: 0, enJuego: 0, total: ms.length };
  if (cid === 'general') {
    var st = stablefordEquipos(), pu = 0, pe = 0;
    r.stb = st; r.total++;
    if (st.usa > st.eur) pu = PTS_STABLEFORD;
    else if (st.eur > st.usa) pe = PTS_STABLEFORD;
    else { pu = PTS_STABLEFORD / 2; pe = PTS_STABLEFORD / 2; }
    if (st.cerrado) { r.usa += pu; r.eur += pe; r.provUsa += pu; r.provEur += pe; }
    else if (st.empezado) { r.enJuego++; r.provUsa += pu; r.provEur += pe; }
  }
  ms.forEach(function (m) {
    var p = calcularPartido(m);
    if (!p) return;
    r.usa += p.puntoUsa; r.eur += p.puntoEur;
    if (p.cerrado) { r.provUsa += p.puntoUsa; r.provEur += p.puntoEur; }
    else if (p.jugados) {
      r.enJuego++;
      var vale = p.valor || 1;
      if (p.arriba > 0) r.provUsa += vale; else if (p.arriba < 0) r.provEur += vale;
      else { r.provUsa += vale / 2; r.provEur += vale / 2; }
    }
  });
  return r;
}

/* ============ conducción: capitanes y subcapitanes ============ */
// Los dos mejores handicaps son capitanes; el 3.º y el 4.º, subcapitanes.
// Las duplas de conducción quedan 1.º con 4.º y 2.º con 3.º.
function conduccion() {
  var orden = E.jugadores.slice().sort(function (a, b) {
    return (Number(a.handicap) || 99) - (Number(b.handicap) || 99);
  });
  if (orden.length < 4) return null;
  return {
    duplaA: { capitan: orden[0], sub: orden[3] },
    duplaB: { capitan: orden[1], sub: orden[2] },
    orden: orden
  };
}
function bloqueConduccion() {
  var c = conduccion();
  if (!c) return '<div class="aviso"><span>👥</span><span>Con menos de 4 jugadores registrados todavía no se pueden definir capitanes.</span></div>';
  function dupla(d, k) {
    return '<div><div class="k">Dupla ' + k + '</div>' +
      '<div class="v">' + esc(d.capitan.nombre) + ' <em>' + esc(d.capitan.handicap) + '</em>' +
      '<br><span class="hint">con ' + esc(d.sub.nombre) + ' · hcp ' + esc(d.sub.handicap) + '</span></div></div>';
  }
  return '<section class="card"><div class="sec-tit"><h2>Conducción</h2>' +
    '<span class="eyebrow">por handicap</span></div>' +
    '<div class="destacados">' + dupla(c.duplaA, 1) + dupla(c.duplaB, 2) + '</div>' +
    nota('<div class="candado"><span>🏌️</span><span>Capitanes: los dos mejores handicaps. Subcapitanes: el tercero y el cuarto. ' +
    'Se arma 1.º con 4.º y 2.º con 3.º. Se recalcula solo a medida que cargan sus handicaps.</span></div>') + '</section>';
}

/* ============ vistas ============ */
// Cada jornada se nombra por su cancha (nombre corto): Miramar, Acantilados, Marayui, Catedral.
function etiquetaCancha(c) {
  var n = String(c.nombre || c.id).replace(/\b(golf|links|club|country)\b/gi, '').replace(/[·-].*$/, '').replace(/^\s*la\s+/i, '').trim();
  return n || String(c.id);
}
function chipsCancha(sel, acc, conGeneral) {
  var h = '<div class="seg" role="group">';
  if (conGeneral) h += '<button data-acc="' + acc + '" data-v="general" aria-pressed="' + (sel === 'general') + '">General</button>';
  E.canchas.forEach(function (c) {
    h += '<button data-acc="' + acc + '" data-v="' + c.id + '" aria-pressed="' + (sel === c.id) + '">' + esc(etiquetaCancha(c)) + '</button>';
  });
  return h + '</div>';
}

function vistaPosiciones() {
  var lista = ordenar(acumulado(UI.canchaLb));
  var c = UI.canchaLb === 'general' ? null : cancha(UI.canchaLb);
  var titulo = c ? esc(c.nombre) : 'Las ' + canchasIndividual().length + ' vueltas';
  var max = 1; lista.forEach(function (a) { if (UI.metrica === 'stableford' && a.pts > max) max = a.pts; });

  var h = '<div class="pila">' + chipsCancha(UI.canchaLb, 'lb-cancha', true) + panelEquipos(UI.canchaLb) +
    '<div class="seg" role="group">' +
    '<button data-acc="metrica" data-v="neto" aria-pressed="' + (UI.metrica === 'neto') + '">Medal neto</button>' +
    '<button data-acc="metrica" data-v="bruto" aria-pressed="' + (UI.metrica === 'bruto') + '">Bruto</button>' +
    '<button data-acc="metrica" data-v="stableford" aria-pressed="' + (UI.metrica === 'stableford') + '">Stableford</button></div>' +
    '<section class="card lb"><div class="lb-cab"><h2>' + titulo + '</h2><span class="eyebrow">' +
    (UI.metrica === 'stableford' ? 'puntos' : (UI.metrica === 'neto' ? 'golpes netos' : 'golpes brutos')) + '</span></div>';

  if (!lista.filter(function (a) { return a.thru > 0; }).length) {
    h += '<p class="vacio">Todavía no hay golpes cargados.<br>Andá a <b>Cargar</b> y arrancá por el hoyo 1.</p>';
  } else {
    lista.forEach(function (a) {
      var v = valorMetrica(a);
      var ancho = (UI.metrica === 'stableford' && a.thru > 0) ? Math.round(Math.max(a.pts, 0) / max * 100) : 0;
      var meta = ['HCP ' + (Number(a.jug.handicap) || 0)];
      if (UI.canchaLb === 'general') meta.push(a.vueltas + (a.vueltas === 1 ? ' vuelta' : ' vueltas'));
      if (a.thru > 0 && a.thru % 18 !== 0) meta.push('<span class="thru">hoyo ' + a.thru + '</span>');
      else if (a.thru > 0) meta.push('completa');
      if (a.birdies) meta.push(a.birdies + ' birdie' + (a.birdies > 1 ? 's' : ''));
      if (a.eagles) meta.push(a.eagles + ' eagle' + (a.eagles > 1 ? 's' : ''));
      h += '<button class="lb-row" data-acc="ver-jug" data-v="' + esc(a.jug.matricula) + '">' +
        (ancho ? '<i class="barra" style="width:' + ancho + '%"></i>' : '') +
        '<span class="pos' + (a.pos === 1 ? ' p1' : '') + '">' + (a.pos ? (a.empate ? '=' : '') + a.pos : '–') + '</span>' +
        avatar(a.jug) +
        '<span><span class="lb-nom' + claseTxt(a.jug) + '">' + esc(a.jug.nombre) + '</span>' +
        '<span class="lb-meta">' + meta.join(' · ') + '</span></span>' +
        '<span class="lb-val"><b>' + (a.thru ? v.b : '–') + '</b><span>' + (a.thru ? v.s : 'sin cargar') + '</span></span></button>';
    });
  }
  return h + '</section></div>';
}

function panelEquipos(cid) {
  if (!(E.partidos || []).length) return '';
  var r = marcadorRyder(cid);
  if (!r.total) return '';
  var c = cid === 'general' ? null : cancha(cid);
  var fmt = c ? (FORMATOS[c.formato] || '') : '';
  var estado = r.provUsa === r.provEur ? 'iguales'
    : (r.provUsa > r.provEur ? nombreEquipo('rojo') : nombreEquipo('azul')) + ' arriba';
  return '<section class="card"><div class="lb-cab"><h2>Ryder Cup</h2><span class="eyebrow">' +
    esc(fmt ? fmt + ' · ' + estado : estado) + '</span></div>' + marcadorHTML(r) +
    '<div class="acc" style="padding-top:10px"><button class="btn fin" data-acc="tab" data-v="ryder">Ver los partidos →</button></div></section>';
}

/* Líneas ya decididas para la gira (Andres, 27/11 a la noche). Se ven en la Ryder
   antes de cargarlas, con el handicap que tiene cada uno en la app, y se cargan
   a la planilla con un toque. Cada jugador va como [apellido, apodo]: se busca
   por el apellido en el nombre y, si no, por el apodo. */
var LINEAS_GIRA = {
  acantilados: [
    { usa: [['Santamarina', 'Luqui'], ['Beccar', 'Nari']], eur: [['Caputo', 'Bauti'], ['Benvenuto', 'Benve']] },
    { usa: [['Arizu', 'Mati'], ['Boero', 'Boa']],          eur: [['Bergada', 'Sebas'], ['Socas', 'Fran']] },
    { usa: [['Paz', 'Ini'], ['Urtubey', 'Chino']],         eur: [['Benitez', 'Toba'], ['Viboud', 'Vibu']] }
  ]
};
function normGira(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim(); }
function jugadorGira(x) {
  var js = (E && E.jugadores) || [], ap = normGira(x[0]), apo = normGira(x[1]), i;
  for (i = 0; i < js.length; i++) if (normGira(js[i].nombre).split(/\s+/).indexOf(ap) >= 0) return js[i];
  for (i = 0; i < js.length; i++) if (normGira(js[i].apodo) === apo || normGira(nomJ(js[i])) === apo) return js[i];
  return null;
}
function lineasGira(cid) {
  var plan = LINEAS_GIRA[cid];
  if (!plan) return null;
  return plan.map(function (l) {
    var r = { usa: l.usa.map(jugadorGira), eur: l.eur.map(jugadorGira), plan: l };
    r.completa = r.usa.concat(r.eur).every(Boolean);
    return r;
  });
}
/* Andres (27/11): que las líneas queden cargadas solas, sin tocar ningún botón.
   El primero que abre la app con sesión las guarda en la planilla. Solo si esa
   cancha todavía no tiene golpes anotados, y una vez por arranque. */
var autoGiraHecho = {};
function autoLineasGira() {
  if (TEST || !SES || !E || !yo()) return;
  Object.keys(LINEAS_GIRA).forEach(function (cid) {
    if (autoGiraHecho[cid]) return;
    var c = cancha(cid), lg = lineasGira(cid);
    if (!c || !lg || !lg.every(function (l) { return l.completa; })) return;
    var mats = function (js) { return js.map(function (j) { return String(j.matricula); }); };
    var clave = function (a) { return a.map(String).sort().join(','); };
    var ms = partidosDe(cid);
    var igual = ms.length === lg.length && lg.every(function (l, k) {
      return clave(ms[k].usa) === clave(mats(l.usa)) && clave(ms[k].eur) === clave(mats(l.eur));
    });
    if (igual) { autoGiraHecho[cid] = true; return; }
    var conGolpes = function (hs) { return (hs || []).some(function (x) { return x != null && x !== ''; }); };
    var ids = {}; ms.forEach(function (m) { ids[m.id] = 1; });
    var anotado = (E.tarjetas || []).some(function (t) { return t.cancha === cid && conGolpes(t.hoyos); }) ||
      (E.tarjetasEquipo || []).some(function (t) { return ids[t.partido] && conGolpes(t.hoyos); });
    if (anotado) { autoGiraHecho[cid] = true; return; }
    autoGiraHecho[cid] = true;
    accionar({ accion: 'partidos', cancha: cid, formato: c.formato || FORMATO_GIRA[cid] || '',
      lista: lg.map(function (l) { return { usa: mats(l.usa), eur: mats(l.eur) }; }) });
  });
}
function nomGira(j, x) { return j ? nomJ(j) : x[1]; }
function hcpGira(j) { return j && j.handicap !== '' && j.handicap != null ? ' <i>' + esc(j.handicap) + '</i>' : ''; }
function lineasGiraHTML(cid) {
  var lg = lineasGira(cid);
  if (!lg) return '';
  var ok = lg.every(function (l) { return l.completa; });
  var h = '<div class="eyebrow" style="padding:10px 0 4px">Líneas precargadas</div>';
  lg.forEach(function (l, k) {
    var lado = function (q) {
      return l[q].map(function (j, z) { return esc(nomGira(j, l.plan[q][z])) + hcpGira(j); }).join(' · ');
    };
    h += '<div class="gen-partido" style="padding:6px 0"><span class="txt-rojo">' + lado('usa') + '</span>' +
      '<span class="eyebrow">L' + (k + 1) + '</span><span class="txt-azul">' + lado('eur') + '</span></div>';
  });
  if (yo() && ok) h += '<div class="acc"><button class="btn pri" data-acc="cargar-lineas-gira" data-v="' + cid + '">Cargar estas líneas y anotar</button></div>';
  else if (!ok) h += '<p class="vacio">Falta encontrar a algún jugador en la lista: armalas a mano.</p>';
  return h;
}

function vistaRyder() {
  var cid = UI.canchaRyder || 'general';
  if (cid === 'general') return vistaRyderGeneral();
  var c = cancha(cid);
  if (!c) return '<p class="vacio">Cargando…</p>';
  var admin = !!yo(), fmt = c.formato || '';   // cualquiera con sesión edita todo (Andres, 20/11)
  var ms = partidosDe(cid), marca = marcadorRyder(cid), gral = marcadorRyder('general');
  var arma = puedeArmar('usa') || puedeArmar('eur');
  var armando = arma && UI.armando === cid;   // el editor se abre solo si lo piden

  var h = '<div class="pila">' + chipsCancha(cid, 'ryder-cancha', true);

  h += '<section class="card"><div class="lb-cab"><h2>Ryder Cup</h2>' +
    '<span class="eyebrow">' + gral.total + ' partidos</span></div>' +
    marcadorHTML(gral) + '</section>';

  h += '<section class="card"><div class="sec-tit"><h2>' + esc(c.nombre) + '</h2>' +
    '<span class="pin' + (fmt ? '' : ' recibe') + '">' + (FORMATOS[fmt] || 'sin definir') + '</span></div>' +
    selectorModalidad(c, admin);

  if (!fmt) {
    h += '<p class="vacio">' + (admin
      ? 'Elegí acá arriba con qué se juega hoy y después armá los partidos.'
      : 'El organizador todavía no definió la modalidad de este día.') + '</p></section></div>';
    return h;
  }

  if (armando) {
    h += '</section>' + editorLineas(c);
    if (ms.length) h += '<div class="acc"><button class="btn pri" data-acc="armar-lineas" data-v="">Listo, ver los partidos</button></div>';
    return h + '</div>';
  }
  if (!ms.length) {
    if (LINEAS_GIRA[cid]) h += lineasGiraHTML(cid);
    else h += '<p class="vacio">Todavía no están armadas las líneas de esta cancha. Se arman la noche anterior.</p>';
    h += ''+
      (arma ? '<div class="acc"><button class="btn fin" data-acc="armar-lineas" data-v="' + cid + '">✏️ Armar las líneas a mano</button></div>' : '');
    return h + '</section></div>';
  }

  h += marcadorHTML(marca) + '</section>';

  var lsR = lineasDe(cid), puedeAnotar = !!yo();
  var botonesLinea = function (m) {
    if (!puedeAnotar) return '';
    var bs = [];
    lsR.forEach(function (l, k) {
      if (l.ms.indexOf(m) < 0) return;
      var txt = l.lado ? 'Anotar ' + nombreEquipo(l.lado === 'usa' ? 'rojo' : 'azul') + ' · línea ' + (k + 1) : 'Anotar la línea ' + (k + 1);
      bs.push('<button class="btn' + (l.lado ? (l.lado === 'usa' ? ' txt-rojo' : ' txt-azul') : '') + '" data-acc="ir-linea" data-v="' + cid + '" data-i="' + k + '">' + esc(txt) + ' →</button>');
    });
    return bs.length ? '<div class="acc ir-lineas">' + bs.join('') + '</div>' : '';
  };

  ms.forEach(function (m, k) {
    var p = calcularPartido(m);
    if (!p) return;
    h += '<section class="card partido">' +
      '<div class="p-cab"><span class="eyebrow">Partido ' + (k + 1) + '</span>' +
      '<span class="p-estado">' + esc(p.cerrado ? (FORMATOS[p.fmt] || '') : (p.jugados ? 'hoyo ' + p.jugados : 'sin empezar')) + '</span></div>' +
      '<div class="match">' +
      '<div class="m-lado izq">' + p.usa.map(function (j) { return filaJugadorMatch(j, 'usa'); }).join('') + '</div>' +
      badgeMatch(p) +
      '<div class="m-lado der">' + p.eur.map(function (j) { return filaJugadorMatch(j, 'eur'); }).join('') + '</div>' +
      '</div>' + tiraHoyos(p) + (p.medal ? detalleScramble(p, admin) : '') + botonesLinea(m) + '</section>';
  });

  if (arma) h += '<div class="acc"><button class="btn" data-acc="armar-lineas" data-v="' + cid + '">✏️ Editar las líneas</button></div>';
  /* La Catedral (Andres, 28/11): para probar las líneas cargando desde varios celulares
     y después dejarla limpia. Borra solo los scores de esta cancha; las líneas quedan. */
  if (cid === 'catedral' && yo()) {
    var hayScores = (E.tarjetas || []).some(function (t) { return t.cancha === cid && (t.hoyos || []).some(function (g) { return g != null; }); });
    h += '<section class="card"><div class="sec-tit"><h2>Borrar los scores de prueba</h2></div>' +
      '<div class="acc"><button class="btn peli" data-acc="reiniciar" data-v="' + cid + '">🗑 Borrar los scores de La Catedral</button></div>' +
      nota('<div class="candado solo"><span>🗑</span><span>Borra <b>solo los golpes cargados en La Catedral</b>' +
      (hayScores ? '' : ' (ahora no hay ninguno)') + '. Las líneas quedan armadas y las otras canchas no se tocan. Lo ven todos al instante.</span></div>') + '</section>';
  }
  if (admin && fmt === 'scramble') h += nota('<div class="candado solo"><span>🧮</span><span>El <b>handicap de cada equipo</b> lo carga el ' +
    'comité en cada partido. Vacío = la fórmula de la app (el número gris).</span></div>');
  h += nota(fmt === 'scramble' ? notaScramble()
    : '<div class="candado solo"><span>⛳</span><span>Handicap por <b>diferencia al 100%</b>: el bando de menor handicap juega scratch y el otro recibe la diferencia en los hoyos de menor índice.</span></div>');
  return h + '</div>';
}
/* ============ armado de líneas (lo hacen los capitanes) ============ */
// Cuántos partidos tiene cada modalidad y cuántos jugadores van por lado.
var CUPOS = { fourball: [3, 2], foursomes: [3, 2], scramble: [2, 3], singles: [6, 1] };
function cuposFmt(fmt) { return CUPOS[fmt] || [3, 2]; }
function tituloPartido(fmt, n) {
  if (fmt === 'singles') return 'Partido ' + n + ' · línea ' + Math.ceil(n / 2);
  if (fmt === 'scramble') return 'Partido ' + n + ' · líneas ' + (2 * n - 1) + ' y ' + (2 * n);
  return 'Línea ' + n;
}
function nomJ(j) { return j ? (String(j.apodo || '').replace(/\s*\(.*\)\s*$/, '').trim() || nombreCorto(j.nombre)) : '—'; }
function delEquipo(eq) {
  return E.jugadores.filter(function (j) { return j.equipo === eq; })
    .sort(function (a, b) { return (Number(a.handicap) || 99) - (Number(b.handicap) || 99); });
}
function editorLineas(c) {
  var fmt = c.formato, cu = cuposFmt(fmt), ms = partidosDe(c.id), porN = {}, usado = { usa: {}, eur: {} };
  ms.forEach(function (m, k) {
    var n = numPartido(m, k); porN[n] = m;
    ['usa', 'eur'].forEach(function (l) { m[l].forEach(function (x) { usado[l][x] = n; }); });
  });
  var h = '<section class="card"><div class="sec-tit"><h2>Armar las líneas</h2><span class="eyebrow">' + esc(FORMATOS[fmt] || '') + '</span></div>';
  for (var n = 1; n <= cu[0]; n++) {
    var m = porN[n];
    h += '<div class="ed-linea"><div class="eyebrow">' + esc(tituloPartido(fmt, n)) + '</div><div class="ed-lados">';
    ['usa', 'eur'].forEach(function (lado) {
      var eq = lado === 'usa' ? 'rojo' : 'azul', js = delEquipo(eq), puede = puedeArmar(lado), act = m ? m[lado] : [];
      h += '<div class="ed-lado ' + (lado === 'usa' ? 'r' : 'a') + '"><b>' + esc(nombreEquipo(eq)) + '</b>';
      for (var q = 0; q < cu[1]; q++) {
        var val = String(act[q] || '');
        if (puede) {
          h += '<select data-acc="ed-linea" data-v="' + c.id + '" data-i="' + n + '" data-lado="' + lado + '" data-q="' + q + '">' +
            '<option value="">—</option>' + js.map(function (j) {
              var mat = String(j.matricula), en = usado[lado][mat];
              return '<option value="' + esc(mat) + '"' + (mat === val ? ' selected' : '') + '>' + esc(nomJ(j)) + ' · ' + esc(j.handicap) +
                (en && en !== n ? ' (en ' + (fmt === 'singles' || fmt === 'scramble' ? 'P' : 'L') + en + ')' : '') + '</option>';
            }).join('') + '</select>';
        } else h += '<span class="ed-nom">' + esc(val ? nomJ(jugador(val)) : '—') + '</span>';
      }
      h += '</div>';
    });
    h += '</div>';
    if (m && m.usa.length && m.eur.length) {
      var lsE = lineasDe(c.id), bE = [];
      lsE.forEach(function (l, k) {
        if (l.ms.indexOf(m) < 0) return;
        bE.push('<button class="btn pri" data-acc="ir-linea" data-v="' + c.id + '" data-i="' + k + '">' +
          esc(l.lado ? 'Anotar ' + nombreEquipo(l.lado === 'usa' ? 'rojo' : 'azul') : 'Arrancar a anotar') + ' →</button>');
      });
      h += '<div class="acc" style="padding:8px 0 0">' + bE.join('') + '</div>';
    }
    h += '</div>';
  }
  var caps = ['rojo', 'azul'].map(function (eq) {
    var cp = jugador(E.equipos && E.equipos[eq] && E.equipos[eq].capitan);
    return nombreEquipo(eq) + ': ' + (cp ? nomJ(cp) : 'sin capitán');
  }).join(' · ');
  h += nota('<div class="candado solo"><span>✍️</span><span>Las líneas no se sortean: cualquiera elige a los jugadores de una línea ' +
    '(se guarda al elegir) y toca <b>Arrancar a anotar</b>. Se puede cambiar cuando quieran. Si elegís a alguien que estaba en otra línea, ' +
    'pasa a esta. Capitanes: ' + esc(caps) + '.</span></div>');
  return h + '</section>';
}

/* Vista general: los puntos de toda la Ryder, cancha por cancha y partido por
   partido, más los equipos y los capitanes. */
function vistaRyderGeneral() {
  var gral = marcadorRyder('general'), admin = !!yo(), y = yo();
  var h = '<div class="pila">' + chipsCancha('general', 'ryder-cancha', true) +
    '<section class="card"><div class="lb-cab"><h2>Ryder Cup</h2><span class="eyebrow">' + gral.total + ' partidos</span></div>' +
    marcadorHTML(gral) + '</section>';

  var st = gral.stb || stablefordEquipos();
  h += contadorStableford(st);

  h += '<section class="card"><div class="sec-tit"><h2>Cancha por cancha</h2><span class="eyebrow">puntos</span></div>';
  E.canchas.forEach(function (c) {
    var r = marcadorRyder(c.id), ms = partidosDe(c.id);
    var enJuegoPts = ms.reduce(function (s, m) { return s + (fmtDe(m, c) === 'scramble' ? PTS_SCRAMBLE : 1); }, 0);
    h += '<button class="gen-cancha" data-acc="ryder-cancha" data-v="' + c.id + '">' +
      '<span class="gc-nom"><b>' + esc(etiquetaCancha(c)) + '</b><i>' + esc((FORMATOS[c.formato] || 'sin modalidad') + ' · ' + fechaCancha(c)) + '</i></span>' +
      '<span class="gc-pts"><b class="txt-rojo">' + fmtPunto(r.usa) + '</b><span>–</span><b class="txt-azul">' + fmtPunto(r.eur) + '</b></span>' +
      '<span class="gc-est">' + (!cuentaRyder(c.id) ? 'no cuenta para la Ryder' : '') + (!cuentaRyder(c.id) && ms.length ? ' · ' : '') + (!cuentaRyder(c.id) && !ms.length ? '' : !ms.length ? (LINEAS_GIRA[c.id] ? 'líneas precargadas, falta cargarlas' : 'sin líneas') : (r.enJuego ? r.enJuego + ' en juego' : (r.total && (r.usa + r.eur) >= enJuegoPts - 1e-9 ? 'terminada' : fmtPts(enJuegoPts) + ' pts en juego'))) + '</span></button>';
    if (!ms.length && LINEAS_GIRA[c.id]) lineasGira(c.id).forEach(function (l, k) {
      var lado = function (q) { return l[q].map(function (j, z) { return nomGira(j, l.plan[q][z]); }).join(' · '); };
      h += '<div class="gen-partido"><span class="txt-rojo">' + esc(lado('usa')) + '</span><span class="eyebrow">L' + (k + 1) +
        '</span><span class="txt-azul">' + esc(lado('eur')) + '</span></div>';
    });
    ms.forEach(function (m, k) {
      var p = calcularPartido(m);
      if (!p) return;
      h += '<div class="gen-partido"><span class="txt-rojo">' + esc(p.usa.map(nomJ).join(' · ')) + '</span>' +
        badgeMatch(p) + '<span class="txt-azul">' + esc(p.eur.map(nomJ).join(' · ')) + '</span></div>';
    });
  });
  h += '</section>';

  // equipos y capitanes
  var editaEq = !!y && (admin || !!capitanDe(y.matricula));
  h += '<section class="card"><div class="sec-tit"><h2>Equipos y capitanes</h2></div><div class="gen-equipos">';
  ['rojo', 'azul'].forEach(function (eq) {
    var cap = E.equipos && E.equipos[eq] ? String(E.equipos[eq].capitan || '') : '';
    h += '<div class="gen-eq ' + (eq === 'rojo' ? 'r' : 'a') + '"><b>' + esc(nombreEquipo(eq)) + ' · ' + delEquipo(eq).length + '</b>';
    if (admin) h += '<label class="gen-cap">Capitán <select data-acc="ed-capitan" data-v="' + eq + '"><option value="">—</option>' +
      E.jugadores.map(function (j) { return '<option value="' + esc(j.matricula) + '"' + (String(j.matricula) === cap ? ' selected' : '') + '>' + esc(nomJ(j)) + '</option>'; }).join('') +
      '</select></label>';
    h += delEquipo(eq).map(function (j) {
      var esCap = String(j.matricula) === cap;
      return '<div class="gen-jug"><span>' + (esCap ? '🧢 ' : '') + esc(nomJ(j)) + ' <i>' + esc(j.handicap) + '</i></span>' +
        (editaEq ? '<button class="btn fin" data-acc="pasar-equipo" data-v="' + esc(j.matricula) + '" data-i="' + (eq === 'rojo' ? 'azul' : 'rojo') + '">' +
          (eq === 'rojo' ? '→' : '←') + '</button>' : '') + '</div>';
    }).join('');
    h += '</div>';
  });
  h += '</div>' + nota('<div class="candado solo"><span>🧢</span><span>El organizador nombra a los dos capitanes. ' +
    'Los capitanes (o el organizador) pasan jugadores de un equipo al otro con la flecha, y en cada cancha arman sus líneas.</span></div>') + '</section>';
  h += panelReinicio();   // Reiniciar a cero, abajo de todo en Ryder → General
  return h + '</div>';
}

function notaScramble() {
  return '<div class="candado solo"><span>⛳</span><span><b>Scramble de a 3, 9 hoyos (1 al 9, desde azules), sin handicap.</b> Tiran los tres, eligen la mejor ' +
    'pelota y desde ahí vuelven a tirar los tres. Cada trío sale en su propia línea, con los de su equipo, y lleva una sola tarjeta. <b>Gana el que hace menos golpes en los 9 hoyos.</b> ' +
    'Cada partido de 3 contra 3 reparte <b>' + fmtPts(PTS_SCRAMBLE) + ' puntos</b>; empate, ' + fmtPts(PTS_SCRAMBLE / 2) + ' para cada uno. ' +
    'En cada hoyo se anota <b>de quién fue la salida</b>: tiene que haber <b>al menos ' + SALIDAS_MIN + ' de cada jugador</b> en los 9 hoyos (la app no deja que uno se lleve tantas que a otro no le alcancen). El equipo que no cumple <b>pierde el match</b>. ' +
    '<b>Marayui finalmente no cuenta para la Ryder:</b> los resultados quedan guardados, pero no suman al total.</span></div>';
}
function detalleScramble(p, admin) {
  return '<div class="sc-res">' + [['usa', p.su, 'rojo'], ['eur', p.se, 'azul']].map(function (x) {
    var s = x[1], cls = x[2] === 'rojo' ? 'txt-rojo' : 'txt-azul';
    var res = s.completo ? 'Neto <b>' + fmtNum(s.neto) + '</b>' : (s.thru ? 'Bruto ' + s.bruto + ' en ' + s.thru : 'Sin empezar');
    var sal = s.thru ? (s.cumple ? ' · salidas OK' : ' · <span class="sc-falta">faltan salidas</span>') : '';
    var hcp = admin
      ? '<label class="sc-hcp">Hcp equipo <input type="number" inputmode="decimal" step="0.1" min="0" max="40" value="' +
        (s.hcp.comite ? s.hcp.valor : '') + '" placeholder="' + s.hcp.valor + '" data-acc="ed-hcp-eq" data-v="' + esc(p.m.id) +
        '" data-i="' + x[0] + '"></label>'
      : '<span>hcp ' + fmtNum(s.hcp.valor) + (s.hcp.comite ? '' : ' (fórmula)') + '</span>';
    return '<div class="sc-l"><span class="' + cls + '">' + esc(nombreEquipo(x[2])) + '</span><span>' + res +
      (s.completo ? ' <i>(' + s.bruto + ' − ' + fmtNum(s.hcp.valor) + ')</i>' : '') + sal + '</span>' + hcp + '</div>';
  }).join('') + '</div>';
}

// La modalidad se decide el mismo día: no hay nada atado a la jornada.
function selectorModalidad(c, admin) {
  // En la gira las modalidades están fijas (Acantilados y Miramar four-ball, Marayui scramble,
  // La Catedral individuales): no se muestra el selector (Andres, 20/11).
  if (FORMATO_GIRA[c.id]) return '';
  if (!admin) return nota('<div class="candado"><span>🎛️</span><span>Se juega <b>' +
    (FORMATOS[c.formato] || 'con la modalidad que defina el organizador') + '</b>. La elige él antes de salir.</span></div>');
  return '<div class="grid2" style="grid-template-columns:1fr"><div class="campo">' +
    '<label>Con qué se juega hoy</label><div class="pick-eq pick-4">' +
    [['foursomes', 'Foursomes'], ['fourball', 'Four-ball'], ['singles', 'Singles'], ['scramble', 'Scramble de a 3'], ['', 'Sin definir']]
      .map(function (f) {
        return '<button data-acc="formato" data-v="' + c.id + '" data-i="' + f[0] + '" aria-pressed="' +
          ((c.formato || '') === f[0]) + '">' + f[1] + '</button>';
      }).join('') + '</div>' +
    nota('<div class="candado"><span>🎛️</span><span>La modalidad se elige el mismo día: cualquiera, cualquier día. El scramble se juega a 9 hoyos y no suma para el individual. ' +
    'Si la cambiás se borran los partidos ya armados de esa jornada.</span></div>') +
    '</div></div>';
}

function filaJugadorMatch(j, lado) {
  var src = fotoSrc(j, 120);
  var foto = src ? '<img class="m-foto ' + lado + '" src="' + esc(src) + '" alt="">'
                 : '<span class="m-foto ' + lado + '">' + esc(inicial(j)) + '</span>';
  return '<div class="m-jug">' + foto +
    '<span class="m-nom">' + esc(nombreCorto(j.nombre)) + '</span>' +
    '<span class="m-hcp">' + esc(j.handicap) + '</span></div>';
}
function badgeMatch(p) {
  var cls = !p.jugados ? 'sin' : (p.lider === 'usa' ? 'usa' : (p.lider === 'eur' ? 'eur' : 'as'));
  return '<div class="m-badge ' + cls + '"><b>' + esc(p.badge || '–') + '</b>' +
    (p.sub ? '<span>' + esc(p.sub) + '</span>' : '') + '</div>';
}

function marcadorHTML(r) {
  var tot = r.provUsa + r.provEur, pa = tot ? Math.round(r.provUsa / tot * 100) : 50;
  return '<div class="marcador-eq">' +
    '<div class="lado"><span class="escudo usa">USA</span>' +
    '<span class="nombre">' + esc(nombreEquipo('rojo')) + '<i>' +
    (r.enJuego ? 'proyectado ' + fmtPunto(r.provUsa) : 'puntos') + '</i></span></div>' +
    '<div class="capsula"><span class="c-usa">' + fmtPunto(r.usa) + '</span>' +
    '<span class="c-eur">' + fmtPunto(r.eur) + '</span></div>' +
    '<div class="lado"><span class="escudo eur">EUR</span>' +
    '<span class="nombre">' + esc(nombreEquipo('azul')) + '<i>' +
    (r.enJuego ? 'proyectado ' + fmtPunto(r.provEur) : 'puntos') + '</i></span></div></div>' +
    '<div class="barra-eq"><i class="r" style="width:' + pa + '%"></i><i class="a" style="width:' + (100 - pa) + '%"></i></div>' +
    (r.enJuego ? '<div class="meta-eq"><span>' + r.enJuego + ' en juego</span><span>' +
      (r.total - r.enJuego) + ' de ' + r.total + ' definidos</span></div>' : '');
}
function fmtPunto(n) {
  var r = Math.round(n * 1000) / 1000;
  // el scramble vale 0,75 (y 0,375 el empate): esos no se redondean a medios
  if (Math.abs(r * 2 - Math.round(r * 2)) > 1e-9) return String(r).replace('.', ',');
  return (Math.round(r * 2) / 2).toString().replace('.5', '½').replace(/^0½$/, '½');
}
function tiraHoyos(p) {
  var h = '<div class="p-hoyos">';
  p.hoyos.forEach(function (x, k) {
    if (p.cerradoEn && k >= p.cerradoEn) { h += '<i class="fin">' + (k + 1) + '</i>'; return; }
    var jugado = x.usa != null && x.eur != null;
    var cls = x.gana === 'usa' ? 'u' : (x.gana === 'eur' ? 'e' : (jugado ? 'h' : ''));
    // Hoyo jugado: el gross que lo ganó (o con el que se empató). Sin jugar: el número de hoyo, tenue.
    var g = !jugado || x.gU == null ? null : (x.gana === 'usa' ? x.gU : (x.gana === 'eur' ? x.gE : Math.min(x.gU, x.gE)));
    h += '<i class="' + (cls || 'sin') + '" title="Hoyo ' + (k + 1) + (g != null ? ' · gross ' + g : '') + '">' + (g != null ? g : (k + 1)) + '</i>';
  });
  return h + '</div>';
}

function esFoursomes(c, j) {
  if (!c || !unaPelota(c.formato)) return null;
  var m = partidoDe(c.id, j.matricula);
  return m ? { m: m, lado: ladoDe(m, j.matricula) } : null;
}
/* En la Ryder cualquiera anota cualquier línea (no hay uno designado). Esta vista muestra a los
   cuatro (o dos, en singles), dice quién tiene golpe en el hoyo que están por
   jugar y cómo va el match. Los demás la miran desde su celular: es la misma
   pantalla, con los mismos números. */
/* Cómo va el match, del color del que está arriba: rojo Team USA, azul Team
   Europe, azul marino si van iguales. Es lo primero que se mira entre hoyo y
   hoyo, así que va grande y arriba de la carga. */
function estadoMatchHTML(pr) {
  var dif = Math.abs(pr.arriba);
  var lado = pr.arriba > 0 ? 'rojo' : (pr.arriba < 0 ? 'azul' : '');
  var cls = lado === 'rojo' ? ' es-rojo' : (lado === 'azul' ? ' es-azul' : ' es-iguales');
  var quien = lado ? nombreEquipo(lado) : 'Van iguales', val, pie;
  var N = pr.n || 18, restan = N - pr.jugados;
  if (pr.medal && pr.penalizado) {
    val = pr.cerrado ? 'Gana' : 'Gana si sigue así';
    pie = nombreEquipo(pr.penalizado === 'usa' ? 'rojo' : 'azul') + ' no llega a ' + SALIDAS_MIN + ' salidas de cada jugador: pierde el match';
  } else if (pr.medal) {
    var ab = Math.abs(pr.arriba);
    if (!pr.jugados) { quien = 'Sin empezar'; val = '–'; pie = 'todavía no hay golpes cargados'; cls = ' es-iguales'; }
    else {
      val = ab === 0 ? 'AS' : fmtNum(ab) + (ab === 1 ? ' golpe' : ' golpes');
      pie = pr.cerrado
        ? 'final · neto ' + fmtNum(pr.su.neto) + ' contra ' + fmtNum(pr.se.neto)
        : (pr.comunes ? 'tras ' + pr.comunes + ' hoyo' + (pr.comunes === 1 ? '' : 's') + ' · ' : 'proyectado · ') +
          nombreEquipo('rojo') + ' ' + pr.su.thru + '/' + N + ' · ' + nombreEquipo('azul') + ' ' + pr.se.thru + '/' + N;
    }
  } else if (!pr.jugados) {
    quien = 'Sin empezar'; val = '–'; pie = 'todavía no hay golpes cargados'; cls = ' es-iguales';
  } else if (pr.cerrado && pr.cerradoEn) {
    val = restan > 0 ? dif + '&' + restan : dif + ' arriba';
    pie = 'partido cerrado en el hoyo ' + pr.jugados;
  } else if (pr.jugados === N && pr.arriba === 0) {
    val = 'AS'; pie = 'empatado · medio punto para cada uno';
  } else {
    val = pr.arriba === 0 ? 'AS' : dif + ' arriba';
    pie = 'hoyo ' + pr.jugados + ' · quedan ' + restan;
  }
  return '<div class="estado-match' + cls + '"><span class="em-quien">' + esc(quien) + '</span>' +
    '<b class="em-val">' + esc(val) + '</b><span class="em-pie">' + esc(pie) + '</span></div>';
}

function vistaLinea() {
  var c = canchaActual(), y = yo();
  var sel = lineaSel(c.id);
  if (!sel.l) return null;
  var ms = sel.l.ms, m = ms[0];
  var prs = ms.map(calcularPartido);
  if (prs.some(function (p) { return !p; })) return null;
  var pr = prs[ms.indexOf(m)], varios = ms.length > 1;
  var N = pr.n || 18, fmtM = fmtDe(m, c);
  var i = Math.min(Math.max(UI.hoyo, 0), N - 1);
  var par = Number(c.par[i]) || 4, si = Number(c.si[i]) || (i + 1);
  var fs = unaPelota(fmtM);
  var vsDe = function (x) {
    return x.m.usa.concat(x.m.eur).map(jugador).filter(Boolean).map(function (j) { return nombreCorto(j.nombre); }).join(' vs ');
  };
  var pinGana = function (x) {
    var g = x.hoyos[i].gana;
    return g ? '<span class="pin ' + (g === 'usa' ? 'gana-rojo' : 'gana-azul') + '">' +
      esc(varios ? nombreCorto((g === 'usa' ? x.usa : x.eur)[0].nombre) : (g === 'usa' ? nombreEquipo('rojo') : nombreEquipo('azul'))) +
      ' gana el hoyo</span>' : '';
  };

  // encabezado del hoyo, con el estado del match (en singles, de los dos de la línea)
  var h = '<div class="pila">' + chipsCancha(c.id, 'sel-cancha', false) + selectorCarga(c) + selectorLinea(c, sel) +
    '<section class="card"><div class="p-cab"><span class="eyebrow">Línea ' + (sel.k + 1) + ' · ' + esc(etiquetaCancha(c)) + '</span>' +
    '<span class="p-estado">' + esc(FORMATOS[fmtM] || 'match') + (varios ? ' · ' + ms.length + ' partidos en la línea' : '') + '</span></div>' +
    prs.map(function (x) {
      return (varios ? '<div class="linea-vs">' + esc(vsDe(x)) + '</div>' : '') + estadoMatchHTML(x);
    }).join('') +
    '<div class="hoyo" style="padding-bottom:8px"><div class="n">' + (i + 1) + '</div>' +
    '<div class="datos"><span class="pin">Par ' + par + '</span><span class="pin">HCP ' + si + '</span>' +
    prs.map(pinGana).join('') + '</div></div>';

  // una fila por jugador; en foursomes, una por pareja
  var filas = [];
  ms.forEach(function (mm) {
    if (fs) {
      var gp = golpesUnaPelota(mm);
      ['usa', 'eur'].forEach(function (lado) {
        var js = mm[lado].map(jugador).filter(Boolean);
        var nombres = js.map(function (x) { return nombreCorto(x.nombre); });
        filas.push({ etiqueta: nombres.length > 2 ? nombres.slice(0, -1).join(', ') + ' y ' + nombres[nombres.length - 1] : nombres.join(' y '),
                     sub: nombreEquipo(lado === 'usa' ? 'rojo' : 'azul') + (fmtM === 'scramble' ? ' · hcp equipo ' + (Math.round((lado === 'usa' ? gp.hcpUsa : gp.hcpEur) * 10) / 10) : ''),
                     clase: lado === 'usa' ? ' txt-rojo' : ' txt-azul',
                     golpes: gp[lado][i],
                     valor: tarjetaEquipo(mm.id, lado)[i],
                     destino: 'lado:' + mm.id + '|' + lado });
      });
    } else {
      var js = jugadoresDeLinea(mm), delMatch = mm.usa.concat(mm.eur).map(jugador).filter(Boolean);
      js.forEach(function (x) {
        var rx = golpesMatch(c.id, x, delMatch);
        filas.push({ etiqueta: nombreCorto(x.nombre), sub: 'HCP cancha ' + fmtNum(hcpCancha(c.id, x)) + ' · recibe ' + rx,
                     clase: claseTxt(x),
                     golpes: golpesDif(rx, si),
                     valor: hoyosDe(c.id, x.matricula)[i],
                     destino: 'jug:' + x.matricula,
                     corte: varios && filas.length > 0 && js.indexOf(x) === 0 });
      });
    }
  });

  var puedo = !!y;      // cualquiera puede anotar cualquier línea
  h += filas.map(function (f) {
    return '<div class="pr-fila' + (f.golpes ? ' mejor' : '') + (f.destino.indexOf('lado:') === 0 ? ' lado' : '') + (f.corte ? ' corte' : '') + '">' +
      '<div class="pr-quien"><b class="' + f.clase.trim() + '">' + esc(f.etiqueta) + '</b>' +
      '<i>' + esc(f.sub) + (f.golpes ? ' · ' : '') +
      (f.golpes ? '<b class="tiro' + f.clase + '">' + (f.golpes === 1 ? 'un golpe' : (f.golpes === 2 ? 'dos golpes' : f.golpes + ' golpes')) + '</b>' : '') + '</i></div>' +
      (puedo ? '<button class="rd chico" data-acc="ln-menos" data-v="' + f.destino + '">−</button>' : '<span></span>') +
      '<span class="pr-golpes' + (f.valor == null ? ' sin' : '') + '">' + (f.valor == null ? '–' : f.valor) + '</span>' +
      (puedo ? '<button class="rd chico" data-acc="ln-mas" data-v="' + f.destino + '">+</button>' : '<span></span>') +
      '<span class="pr-pts">' + (f.valor == null ? '' : (f.valor >= LEVANTO ? 'levantó' : 'neto ' + (f.valor - f.golpes))) + '</span>' +
      (puedo && f.destino.indexOf('jug:') === 0 && f.valor !== LEVANTO
        ? '<button class="lev" data-acc="ln-lev" data-v="' + f.destino + '">Levantó (10)</button>' : '') +
      '</div>';
  }).join('');

  h += '<div class="navh" style="margin:12px 14px"><button data-acc="hoyo-prev"' + (i === 0 ? ' disabled' : '') +
    '>← Hoyo ' + (i || 1) + '</button><button class="pri" data-acc="hoyo-next">' +
    (i === N - 1 ? 'Terminar' : 'Hoyo ' + (i + 2) + ' →') + '</button></div>' +
    '<div class="dots">' + c.par.slice(0, N).map(function (_, k) {
      var lleno = prs.every(function (x) { return x.hoyos[k].usa != null && x.hoyos[k].eur != null; });
      return '<button data-acc="ir-hoyo" data-v="' + k + '" class="' + (lleno ? 'hecho' : '') +
        '" aria-current="' + (k === i) + '">' + (k + 1) + '</button>';
    }).join('') + '</div></section>' +

    nota('<div class="candado solo"><span>✍️</span><span>Estás anotando la <b>línea ' + (sel.k + 1) + '</b>' +
      (varios ? ': en singles salen ' + ms.length + ' partidos juntos y cargás a los ' + filas.length : '') + '. ' +
      'Cualquiera puede anotar cualquier línea (una sola persona puede llevar las ' + sel.ls.length + '): ' +
      'arriba elegís cuál. Lo último que se carga es lo que vale y todos lo ven en vivo: la pantalla se actualiza sola.</span></div>') +
    (fmtM === 'scramble' ? nota(notaScramble()) :
    nota('<div class="candado solo"><span>⚖️</span><span>Todos juegan el match con el <b>85%</b> de su handicap. ' +
    'Sobre esos handicaps reducidos, el más bajo ' + (varios ? 'de cada partido ' : '') + 'va scratch y ' +
    (varios ? 'el otro recibe' : 'los demás reciben') + ' la diferencia en los hoyos de menor índice.</span></div>')) +
    prs.map(function (x) { return tiraLinea(x, varios ? vsDe(x) : ''); }).join('') + '</div>';
  return h;
}


// Cómo se viene resolviendo el match, hoyo por hoyo
function tiraLinea(pr, titulo) {
  if (!pr.jugados) return '';
  var h = '<section class="card"><div class="sec-tit"><h2>' + esc(titulo || 'Cómo va el match') + '</h2>' +
    '<span class="eyebrow">' + pr.jugados + ' hoyos</span></div>' +
    '<div class="scroll" style="margin:0 14px 12px"><table class="tc"><thead><tr><th class="lbl">Hoyo</th>';
  var k;
  for (k = 0; k < pr.jugados; k++) h += '<th>' + (k + 1) + '</th>';
  h += '</tr></thead><tbody>';
  [['usa', nombreEquipo('rojo')], ['eur', nombreEquipo('azul')]].forEach(function (f) {
    h += '<tr><td class="lbl">' + esc(f[1]) + '</td>';
    for (k = 0; k < pr.jugados; k++) {
      var v = pr.hoyos[k][f[0]], gana = pr.hoyos[k].gana === f[0];
      h += '<td>' + (v == null ? '·' : (gana ? '<span class="marca c">' + v + (pr.hoyos[k].por === 'segunda' ? '*' : '') + '</span>' : v)) + '</td>';
    }
    h += '</tr>';
  });
  h += '<tr><td class="lbl">Va</td>';
  var arr = 0;
  for (k = 0; k < pr.jugados; k++) {
    if (pr.hoyos[k].gana === 'usa') arr++; else if (pr.hoyos[k].gana === 'eur') arr--;
    h += '<td class="tot">' + (arr === 0 ? 'AS' : (arr > 0 ? '+' + arr : arr)) + '</td>';
  }
  return h + '</tr></tbody></table></div>' +
    nota('<div class="candado"><span>🔎</span><span>Son las <b>mejores bolas netas</b> de cada lado, con los golpes ya ' +
    'descontados. El círculo marca quién ganó el hoyo' + (pr.fmt === 'fourball' ? '; con un asterisco, lo ganó la <b>segunda bola</b> ' +
    '(empataron las mejores y desempató la peor de cada pareja; si también empatan, hoyo empatado)' : '') +
    '. <b>Va</b> es cómo va ' + esc(nombreEquipo('rojo')) +
    '.</span></div>') + '</section>';
}

function selectorCarga(c, armando) {
  if (c && FORMATO_GIRA[c.id]) return '';   // copa: solo líneas, sin "Armar líneas" ni "Mi tarjeta"
  if (!c || !c.formato) return '';
  var hay = lineasDe(c.id).length, md = armando ? 'armar' : (UI.modoCarga === 'mia' ? 'mia' : 'linea');
  return '<div class="seg" role="group">' +
    (hay ? '<button data-acc="modo-carga" data-v="linea" aria-pressed="' + (md === 'linea') + '">Las líneas</button>' : '') +
    '<button data-acc="modo-carga" data-v="armar" aria-pressed="' + (md === 'armar') + '">Armar líneas</button>' +
    (c.formato !== 'scramble' ? '<button data-acc="modo-carga" data-v="mia" aria-pressed="' + (md === 'mia') + '">Mi tarjeta</button>' : '') + '</div>';
}
/* Qué línea se anota. Cualquiera puede anotar cualquiera: la propia sale marcada
   con "vos" y, en el scramble, cada trío va con el color de su equipo. */
function selectorLinea(c, sel) {
  if (!sel || sel.ls.length < 2) return '';
  var y = yo(), mia = y ? lineaDe(c.id, y.matricula) : -1;
  return '<div class="lineas" role="group">' + sel.ls.map(function (l, k) {
    var js = matsDeLinea(l).map(jugador).filter(Boolean);
    var cls = l.lado ? (l.lado === 'usa' ? ' r' : ' a') : '';
    var nombres = js.map(function (j) { return nombreCorto(j.nombre); }).join(' · ');
    return '<button class="' + cls.trim() + '" data-acc="sel-linea" data-v="' + c.id + '" data-i="' + k + '" aria-pressed="' + (k === sel.k) + '">' +
      '<b>Línea ' + (k + 1) + (k === mia ? ' <em>vos</em>' : '') + '</b><span>' + esc(nombres) + '</span></button>';
  }).join('') + '</div>';
}

/* Scramble: carga de la tarjeta del equipo. Una pantalla para los dos modos
   (Mi línea / Mi tarjeta), porque en el scramble la línea es el equipo. */
function vistaScramble(c, sel) {
  var m = sel.l.ms[0], pr = calcularPartido(m);
  if (!pr) return '<p class="vacio">Cargando…</p>';
  var lado = sel.l.lado, otro = lado === 'usa' ? 'eur' : 'usa';
  var st = lado === 'usa' ? pr.su : pr.se, sr = lado === 'usa' ? pr.se : pr.su;
  var N = pr.n, i = Math.min(Math.max(UI.hoyo, 0), N - 1);
  var par = Number(c.par[i]) || 4, si = Number(c.si[i]) || (i + 1);
  var arr = tarjetaEquipo(m.id, lado), sal = salidasEquipo(m.id, lado), g = arr[i], s = sal[i] || null;
  var eq = lado === 'usa' ? 'rojo' : 'azul', cls = eq === 'rojo' ? 'txt-rojo' : 'txt-azul';
  var nombres = st.js.map(function (x) { return nombreCorto(x.nombre); });

  var h = '<div class="pila">' + chipsCancha(c.id, 'sel-cancha', false) + selectorCarga(c) + selectorLinea(c, sel) +
    '<section class="card"><div class="p-cab"><span class="eyebrow">Línea ' + (sel.k + 1) + ' · ' + esc(etiquetaCancha(c)) + '</span>' +
    '<span class="p-estado">Scramble de a 3 · ' + N + ' hoyos</span></div>' + estadoMatchHTML(pr) +
    '<div class="hoyo"><div class="eyebrow ' + cls + '">' + esc(nombreEquipo(eq)) + ' · ' + esc(nombres.join(', ')) + '</div>' +
    '<div class="n">' + (i + 1) + '</div>' +
    '<div class="datos"><span class="pin">Par ' + par + '</span><span class="pin">HCP ' + si + '</span></div>' +

    '<div class="sal-tit">¿De quién fue la salida?</div><div class="salidas">' +
    st.js.map(function (j) {
      var n = st.cuenta[j.matricula], ok = n >= st.min, esta = s === String(j.matricula);
      var lleno = !esta && n >= st.tope;
      return '<button data-acc="sc-salida" data-v="' + esc(j.matricula) + '" aria-pressed="' + esta + '"' + (lleno ? ' disabled' : '') + '>' +
        '<b>' + esc(st.ini[j.matricula]) + '</b><span>' + esc(nombreCorto(j.nombre)) + '</span>' +
        '<i class="' + (ok ? 'ok' : '') + '">' + n + (ok ? ' ✓' : ' de ' + st.min) + '</i></button>';
    }).join('') + '</div>' + avisoSalidas(st) +

    '<div class="marcador"><button class="rd" data-acc="sc-menos" aria-label="Un golpe menos">−</button>' +
    '<span class="val' + (g == null ? ' sin' : '') + '">' + (g == null ? '–' : g) + '</span>' +
    '<button class="rd" data-acc="sc-mas" aria-label="Un golpe más">+</button></div>' +
    '<div class="hint">' + (g == null ? 'Golpes del equipo en este hoyo' : 'Golpes del equipo en este hoyo: <b>' + g + '</b>') + '</div>' +
    '<div class="rapidos">' +
    [[par - 2, 'Eagle'], [par - 1, 'Birdie'], [par, 'Par'], [par + 1, 'Bogey']].map(function (q) {
      return '<button data-acc="sc-set" data-v="' + q[0] + '"' + (g === q[0] ? ' style="border-color:var(--verde)"' : '') +
        '><b>' + q[0] + '</b>' + q[1] + '</button>';
    }).join('') +
    '<button class="brr" data-acc="sc-borrar"><b>–</b>Borrar</button></div>' +
    '<div class="navh"><button data-acc="hoyo-prev"' + (i === 0 ? ' disabled' : '') + '>← Hoyo ' + (i || 1) + '</button>' +
    '<button class="pri" data-acc="hoyo-next">' + (i === N - 1 ? 'Terminar' : 'Hoyo ' + (i + 2) + ' →') + '</button></div>' +
    '<div class="dots">' + c.par.slice(0, N).map(function (_, k) {
      return '<button data-acc="ir-hoyo" data-v="' + k + '" class="' + (arr[k] != null ? 'hecho' : '') + '" aria-current="' + (k === i) + '">' + (k + 1) + '</button>';
    }).join('') + '</div></div>' +
    '<div class="puntos"><div><b>' + (st.thru ? st.bruto : '–') + '</b><span>Bruto</span></div>' +
    '<div><b>' + (st.thru ? signo(st.bruto - st.parJug) : '–') + '</b><span>vs par</span></div>' +
    '<div><b>' + fmtNum(st.hcp.valor) + '</b><span>Hcp eq.' + (st.hcp.comite ? '' : '*') + '</span></div>' +
    '<div><b>' + (st.completo ? fmtNum(st.neto) : '–') + '</b><span>Neto</span></div></div></section>';

  // la tarjeta como en papel: golpes y la inicial de la salida en cada hoyo
  h += '<section class="card"><div class="sec-tit"><h2>Tarjeta del equipo</h2><span class="eyebrow">' + st.thru + ' de ' + N + '</span></div>' +
    '<div class="scroll" style="margin:0 14px 12px"><table class="tc"><thead><tr><th class="lbl">Hoyo</th>';
  var k;
  for (k = 0; k < N; k++) h += '<th>' + (k + 1) + '</th>';
  h += '<th>Tot</th></tr></thead><tbody><tr><td class="lbl">Par</td>';
  for (k = 0; k < N; k++) h += '<td>' + (Number(c.par[k]) || 4) + '</td>';
  h += '<td class="tot">' + c.par.slice(0, N).reduce(function (a, b) { return a + (Number(b) || 4); }, 0) + '</td></tr><tr><td class="lbl">Golpes</td>';
  for (k = 0; k < N; k++) h += '<td>' + (arr[k] == null ? '·' : arr[k]) + '</td>';
  h += '<td class="tot">' + (st.thru ? st.bruto : '') + '</td></tr><tr><td class="lbl">Salida</td>';
  for (k = 0; k < N; k++) h += '<td>' + (sal[k] && st.ini[sal[k]] ? esc(st.ini[sal[k]]) : '·') + '</td>';
  h += '<td></td></tr></tbody></table></div></section>';

  // el match en vivo contra el otro trío (salen juntos, cada equipo anota su tarjeta)
  var kRival = -1;
  sel.ls.forEach(function (l, k) { if (l.ms[0] === m && l.lado === otro) kRival = k; });
  var kU = lado === 'usa' ? sel.k : kRival, kE = lado === 'eur' ? sel.k : kRival;
  var hu = tarjetaEquipo(m.id, 'usa'), he = tarjetaEquipo(m.id, 'eur'), acum = 0;
  var filaEq = function (ld, hs, st2) {
    var eq2 = ld === 'usa' ? 'rojo' : 'azul', kk = ld === 'usa' ? kU : kE;
    var f = '<tr><td class="lbl ' + (eq2 === 'rojo' ? 'txt-rojo' : 'txt-azul') + '">' + esc(nombreEquipo(eq2)) +
      (kk >= 0 ? ' <small>L' + (kk + 1) + '</small>' : '') + '</td>';
    for (var q = 0; q < N; q++) {
      var gana = hu[q] != null && he[q] != null && hu[q] !== he[q] && ((ld === 'usa') === (hu[q] < he[q]));
      f += '<td' + (gana ? ' style="background:' + (eq2 === 'rojo' ? 'var(--usa)' : 'var(--eur)') + ';color:#fff"' : '') + '>' + (hs[q] == null ? '·' : hs[q]) + '</td>';
    }
    return f + '<td class="tot">' + (st2.thru ? st2.bruto : '') + '</td></tr>';
  };
  h += '<section class="card"><div class="sec-tit"><h2>Match en vivo</h2><span class="eyebrow">' +
    (kU >= 0 ? 'Línea ' + (kU + 1) : '') + ' vs ' + (kE >= 0 ? 'Línea ' + (kE + 1) : '') + '</span></div>' +
    '<p class="sc-rival">' + esc(pr.su.js.map(function (x) { return nombreCorto(x.nombre); }).join(', ')) + ' <b>vs</b> ' +
    esc(pr.se.js.map(function (x) { return nombreCorto(x.nombre); }).join(', ')) + '</p>' +
    '<div class="scroll" style="margin:0 14px 12px"><table class="tc"><thead><tr><th class="lbl">Hoyo</th>';
  for (k = 0; k < N; k++) h += '<th>' + (k + 1) + '</th>';
  h += '<th>Tot</th></tr></thead><tbody><tr><td class="lbl">Par</td>';
  for (k = 0; k < N; k++) h += '<td>' + (Number(c.par[k]) || 4) + '</td>';
  h += '<td class="tot">' + c.par.slice(0, N).reduce(function (a, b) { return a + (Number(b) || 4); }, 0) + '</td></tr>' +
    filaEq('usa', hu, pr.su) + filaEq('eur', he, pr.se) + '<tr><td class="lbl">Cómo va</td>';
  for (k = 0; k < N; k++) {
    if (hu[k] == null || he[k] == null) { h += '<td>·</td>'; continue; }
    acum += he[k] - hu[k];
    h += '<td' + (acum ? ' class="' + (acum > 0 ? 'txt-rojo' : 'txt-azul') + '"' : '') + '>' + (acum === 0 ? 'AS' : Math.abs(acum)) + '</td>';
  }
  h += '<td></td></tr></tbody></table></div>' +
    '<p class="sc-rival" style="font-size:13px">Pintado: quién ganó el hoyo. "Cómo va": golpes de diferencia acumulados (rojo = ' +
    esc(nombreEquipo('rojo')) + ', azul = ' + esc(nombreEquipo('azul')) + ').' +
    (kRival >= 0 ? ' El rival anota en la línea ' + (kRival + 1) + '.' : '') + '</p></section>';

  h += nota('<div class="candado solo"><span>✍️</span><span>Cada trío sale en su propia línea y lleva <b>una sola tarjeta</b>. Cualquiera puede anotar cualquier línea ' +
    '(una sola persona puede llevar las ' + sel.ls.length + '): arriba elegís cuál. En cada hoyo, primero tocá de quién fue la salida ' +
    'y después cargá los golpes del equipo: pasa solo al hoyo siguiente.' +
    (st.hcp.comite ? '' : ' *El handicap del equipo es el de la fórmula hasta que el comité cargue el suyo.') + '</span></div>') +
    nota(notaScramble()) + '</div>';
  return h;
}
function avisoSalidas(st) {
  if (st.cumple) return '<p class="sal-aviso ok">Salidas OK: todos tienen al menos ' + st.min + '.</p>';
  var txt = st.faltan.map(function (x) { return nombreCorto(x.j.nombre) + ' ' + x.n; }).join(' · ');
  return '<p class="sal-aviso' + (st.imposible ? ' mal' : (st.totalFaltan >= st.libres ? ' justo' : '')) + '">' +
    (st.imposible ? 'Ya no se llega a ' + st.min + ' de cada uno: el equipo pierde el match. ' : '') + 'Faltan salidas: ' + esc(txt) +
    ' · quedan ' + st.libres + ' hoyo' + (st.libres === 1 ? '' : 's') + '</p>';
}

function vistaCargar() {
  var c = canchaActual(), j = yo();
  if (!c || !j) return '<p class="vacio">Cargando…</p>';
  /* En la copa solo se carga la línea que se está jugando (Andres, 20/11): no hay "Mi tarjeta"
     ni armado de líneas acá; las líneas se arman la noche anterior (con Claude). */
  if (c.formato && !lineasDe(c.id).length)
    return '<div class="pila">' + chipsCancha(c.id, 'sel-cancha', false) +
      '<p class="vacio">Todavía no están armadas las líneas de <b>' + esc(etiquetaCancha(c)) + '</b>. Se arman la noche anterior; ' +
      'apenas estén, acá elegís tu línea y cargás el gross de cada uno.</p></div>';
  if (c.formato === 'scramble') {
    var ssc = lineaSel(c.id);
    if (ssc.l) return vistaScramble(c, ssc);
    return '<div class="pila">' + chipsCancha(c.id, 'sel-cancha', false) +
      '<p class="vacio">Todavía no están armadas las líneas del scramble. Se arman la noche anterior.</p></div>';
  }
  var ln = vistaLinea();
  if (ln) return ln;
  var fs = esFoursomes(c, j);
  var arr = fs ? tarjetaEquipo(fs.m.id, fs.lado) : hoyosDe(c.id, j.matricula);
  var r = fs ? calcTarjeta(c, arr, 0) : calc(c, j);
  var i = Math.min(Math.max(UI.hoyo, 0), 17), o = r.hoyos[i];
  var ida = 0, vta = 0, tot = 0;
  r.hoyos.forEach(function (x, k) { if (x.g != null) { tot += x.g; if (k < 9) ida += x.g; else vta += x.g; } });

  var aviso;
  if (fs) {
    var pareja = fs.m[fs.lado].map(jugador).filter(Boolean).map(function (x) { return nombreCorto(x.nombre); });
    aviso = nota('<div class="candado solo"><span>🤝</span><span><b>' + esc(FORMATOS[c.formato] || 'Una pelota') + ':</b> una sola pelota para ' +
      esc(pareja.join(' y ')) + '. Lo que cargues acá cuenta para todo el equipo y lo puede cargar cualquiera.' +
      (c.formato === 'scramble' ? ' Para la Ryder cuentan los hoyos 1 al 9.' : '') + '</span></div>');
  } else {
    aviso = nota('<div class="candado solo"><span>🔒</span><span>Estás cargando <b class="' + claseTxt(j).trim() +
      '">tu</b> tarjeta. Cuando ya están armadas las líneas, cualquiera puede anotar cualquier línea: ' +
      'en <b>Las líneas</b> elegís cuál.</span></div>');
  }

  var h = '<div class="pila">' + aviso + chipsCancha(c.id, 'sel-cancha', false) +
    selectorCarga(c) +
    '<section class="card"><div class="hoyo">' +
    '<div class="eyebrow">' + esc(c.nombre) + '</div><div class="n">' + (i + 1) + '</div>' +
    '<div class="datos"><span class="pin">Par ' + o.par + '</span><span class="pin">HCP ' + o.si + '</span>' +
    (fs ? '<span class="pin recibe">golpes de match play</span>'
        : (o.rec !== 0 ? '<span class="pin recibe">' + (o.rec > 0 ? 'recibe ' + o.rec + ' golpe' + (o.rec > 1 ? 's' : '') : 'devuelve ' + (-o.rec)) + '</span>'
                       : '<span class="pin">sin golpe</span>')) + '</div>' +
    '<div class="marcador"><button class="rd" data-acc="menos" aria-label="Un golpe menos">−</button>' +
    '<span class="val' + (o.g == null ? ' sin' : '') + '">' + (o.g == null ? '–' : o.g) + '</span>' +
    '<button class="rd" data-acc="mas" aria-label="Un golpe más">+</button></div>' +
    '<div class="hint">' + (o.g == null ? 'Tocá un resultado o usá + / −'
      : (fs ? 'Golpes de la pareja en este hoyo: <b>' + o.g + '</b>'
            : 'Neto ' + o.neto + ' · <b>' + o.pts + ' punto' + (o.pts === 1 ? '' : 's') + '</b>')) + '</div>' +
    '<div class="rapidos">' +
    [[o.par - 2, 'Eagle'], [o.par - 1, 'Birdie'], [o.par, 'Par'], [o.par + 1, 'Bogey']].map(function (q) {
      return '<button data-acc="set" data-v="' + q[0] + '"' + (o.g === q[0] ? ' style="border-color:var(--verde)"' : '') +
        '><b>' + q[0] + '</b>' + q[1] + '</button>';
    }).join('') +
    '<button class="brr" data-acc="borrar"><b>–</b>Borrar</button></div>' +
    '<div class="navh"><button data-acc="hoyo-prev"' + (i === 0 ? ' disabled' : '') + '>← Hoyo ' + (i || 1) + '</button>' +
    '<button class="pri" data-acc="hoyo-next">' + (i === 17 ? 'Terminar' : 'Hoyo ' + (i + 2) + ' →') + '</button></div>' +
    '<div class="dots">' + r.hoyos.map(function (x, k) {
      return '<button data-acc="ir-hoyo" data-v="' + k + '" class="' + (x.g != null ? 'hecho' : '') + '" aria-current="' + (k === i) + '">' + (k + 1) + '</button>';
    }).join('') + '</div></div>' +
    '<div class="puntos"><div><b>' + (ida || '–') + '</b><span>Ida</span></div>' +
    '<div><b>' + (vta || '–') + '</b><span>Vuelta</span></div>' +
    '<div><b>' + (tot || '–') + '</b><span>Total</span></div>' +
    '<div><b>' + (r.thru ? signo(r.vsPar) : '–') + '</b><span>vs par</span></div>' +
    '<div><b>' + r.pts + '</b><span>Puntos</span></div></div></section></div>';
  return h;
}

/* Orden de las tarjetas (Andres, 25/11): Team Europe arriba, su capitán primero y
   el resto por handicap; después Team USA igual, con su capitán primero. Si el
   organizador no nombró capitán, se busca por apodo (Sebas / Mati). */
function capitanEq(eq, js) {
  var m = E.equipos && E.equipos[eq] && E.equipos[eq].capitan;
  if (m && js.some(function (j) { return String(j.matricula) === String(m); })) return String(m);
  var clave = eq === 'azul' ? 'sebas' : 'mati';
  for (var i = 0; i < js.length; i++) {
    var ap = sinTildes(js[i].apodo), no = sinTildes(js[i].nombre);
    if (ap.indexOf(clave) === 0 || no.indexOf(clave) === 0) return String(js[i].matricula);
  }
  return null;
}
function gruposTarjetas(c) {
  function hc(j) { var o = E.hcpCancha && E.hcpCancha[c.id], v = o && o[String(j.matricula)];
    if (v != null && v !== '') return Number(v); var n = numeroHcp(j.handicap); return n == null ? 999 : n; }
  var grupos = [];
  [['azul', 'Team Europe'], ['rojo', 'Team USA'], ['', 'Sin equipo']].forEach(function (g) {
    var js = E.jugadores.filter(function (j) { return g[0] ? j.equipo === g[0] : (j.equipo !== 'azul' && j.equipo !== 'rojo'); });
    if (!js.length) return;
    var cap = g[0] ? capitanEq(g[0], js) : null;
    js.sort(function (a, b) {
      var ca = String(a.matricula) === cap, cb = String(b.matricula) === cap;
      if (ca !== cb) return ca ? -1 : 1;
      return (hc(a) - hc(b)) || String(a.nombre).localeCompare(String(b.nombre));
    });
    var nom = (g[0] && E.equipos && E.equipos[g[0]] && E.equipos[g[0]].nombre) || g[1];
    grupos.push({ eq: g[0], nombre: nom, cap: cap, js: js });
  });
  return grupos;
}

function vistaTarjetas() {
  var c = canchaActual(), modo = UI.vistaTc, ver = UI.tcVer === 2 ? 2 : 1;
  var h = '<div class="pila">' +
    '<div class="seg tc-ver" role="group" aria-label="Diseño">' +
    '<button data-acc="tc-ver" data-v="1" aria-pressed="' + (ver === 1) + '">Versión 1</button>' +
    '<button data-acc="tc-ver" data-v="2" aria-pressed="' + (ver === 2) + '">Versión 2</button></div>' +
    chipsCancha(c.id, 'sel-cancha', false) +
    '<div class="seg" role="group">' +
    '<button data-acc="vista-tc" data-v="bruto" aria-pressed="' + (modo === 'bruto') + '">Bruto</button>' +
    '<button data-acc="vista-tc" data-v="neto" aria-pressed="' + (modo === 'neto') + '">Neto</button>' +
    '<button data-acc="vista-tc" data-v="pts" aria-pressed="' + (modo === 'pts') + '">Puntos</button></div>';
  return h + (ver === 2 ? tarjetasV2(c, modo) : tarjetasV1(c, modo)) + '</div>';
}

function tarjetasV1(c, modo) {
  var h = '<section class="card"><div class="sec-tit"><h2>' + esc(c.nombre) + '</h2><span class="eyebrow">' + esc(fechaCancha(c)) + '</span></div>' +
    '<div class="scroll"><table class="tc"><thead>';
  var enc = '<tr><th class="lbl">Hoyo</th>';
  for (var k = 0; k < 18; k++) { enc += '<th>' + (k + 1) + '</th>'; if (k === 8) enc += '<th class="tot">Ida</th>'; }
  enc += '<th class="tot">Vta</th><th class="tot">Tot</th><th class="tot">Pts</th></tr>';
  var fPar = '<tr><th class="lbl">Par</th>', so = 0, si = 0;
  for (var a = 0; a < 18; a++) {
    var pv = Number(c.par[a]) || 4; fPar += '<th>' + pv + '</th>';
    if (a < 9) so += pv; else si += pv;
    if (a === 8) fPar += '<th class="tot">' + so + '</th>';
  }
  fPar += '<th class="tot">' + si + '</th><th class="tot">' + (so + si) + '</th><th class="tot">–</th></tr>';
  var fSi = '<tr><th class="lbl">HCP hoyo</th>';
  for (var b = 0; b < 18; b++) { fSi += '<th>' + (Number(c.si[b]) || (b + 1)) + '</th>'; if (b === 8) fSi += '<th class="tot"></th>'; }
  fSi += '<th class="tot"></th><th class="tot"></th><th class="tot"></th></tr>';
  h += enc + fPar + fSi + '</thead><tbody>';

  gruposTarjetas(c).forEach(function (g) { g.js.forEach(function (j) {
    var r = calc(c, j), o = 0, n = 0, t = 0;
    var fila = '<tr><td class="lbl' + claseTxt(j) + '">' + esc(nombreCorto(j.nombre)) + (String(j.matricula) === g.cap ? ' <small>(C)</small>' : '') + '</td>';
    r.hoyos.forEach(function (x, k) {
      var val = '·', cls = '';
      if (x.g != null) {
        val = (modo === 'bruto') ? x.g : (modo === 'neto' ? x.neto : x.pts);
        if (modo !== 'pts') {
          var ref = (modo === 'bruto' ? x.g : x.neto) - x.par;
          if (ref <= -2) cls = 'marca cc'; else if (ref === -1) cls = 'marca c';
          else if (ref === 1) cls = 'marca s'; else if (ref >= 2) cls = 'marca ss';
        }
        if (k < 9) o += Number(val); else n += Number(val); t += Number(val);
      }
      fila += '<td>' + (cls ? '<span class="' + cls + '">' + val + '</span>' : val) + '</td>';
      if (k === 8) fila += '<td class="tot">' + (o || '·') + '</td>';
    });
    h += fila + '<td class="tot">' + (n || '·') + '</td><td class="tot">' + (t || '·') + '</td><td class="tot">' + r.pts + '</td></tr>';
  }); });
  return h + '</tbody></table></div></section>' +
    nota('<div class="candado"><span>⛳</span><span>Círculo rojo: bajo par. Cuadrado azul: sobre par. ' +
    'Doble marco: eagle o doble bogey.</span></div>');
}

/* Versión 2: una tarjeta por jugador, ida y vuelta en dos filas de 9 para que entre
   en el celular sin correr de costado. Cada hoyo pintado según cómo le fue. */
function tarjetasV2(c, modo) {
  var h = '<section class="card tc2-cab"><div class="sec-tit"><h2>' + esc(c.nombre) + '</h2><span class="eyebrow">' + esc(fechaCancha(c)) +
    ' · ' + (modo === 'bruto' ? 'golpes brutos' : (modo === 'neto' ? 'golpes netos' : 'puntos Stableford')) + '</span></div></section>';
  function clase(x) {
    if (x.g == null) return 'v';
    if (modo === 'pts') return x.pts >= 4 ? 'e' : (x.pts === 3 ? 'b' : (x.pts === 2 ? 'p' : (x.pts === 1 ? 'o' : 'd')));
    var ref = (modo === 'bruto' ? x.g : x.neto) - x.par;
    return ref <= -2 ? 'e' : (ref === -1 ? 'b' : (ref === 0 ? 'p' : (ref === 1 ? 'o' : 'd')));
  }
  function valor(x) { return x.g == null ? '' : (modo === 'bruto' ? x.g : (modo === 'neto' ? x.neto : x.pts)); }
  function media(r, desde, lbl) {
    var f1 = '<tr class="n"><th>' + lbl + '</th>', f2 = '<tr class="par"><th>Par</th>', f3 = '<tr class="g"><th></th>', tp = 0, tv = 0, hay = false;
    for (var i = desde; i < desde + 9; i++) {
      var x = r.hoyos[i], pts = x.rec > 0 ? '<i>' + new Array(Math.min(x.rec, 3) + 1).join('•') + '</i>' : '';
      f1 += '<td>' + (i + 1) + pts + '</td>';
      f2 += '<td>' + x.par + '</td>'; tp += x.par;
      f3 += '<td><span class="h ' + clase(x) + '">' + valor(x) + '</span></td>';
      if (x.g != null) { hay = true; tv += Number(valor(x)); }
    }
    return f1 + '<td class="t">' + (desde ? 'Vta' : 'Ida') + '</td></tr>' + f2 + '<td class="t">' + tp + '</td></tr>' +
      f3 + '<td class="t"><b>' + (hay ? tv : '') + '</b></td></tr>';
  }
  gruposTarjetas(c).forEach(function (g) {
    h += '<div class="tc2-eq eq-' + (g.eq || 'no') + '"><span>' + esc(g.nombre) + '</span><i>' + g.js.length + ' jugadores</i></div>';
    g.js.forEach(function (j) {
      var r = calc(c, j), cap = String(j.matricula) === g.cap, p = Math.round(hcpCancha(c.id, j));
      var tot = modo === 'bruto' ? r.bruto : (modo === 'neto' ? r.neto : r.pts);
      h += '<section class="card tc2 eq-' + (g.eq || 'no') + '"><div class="tc2-top">' +
        '<div class="tc2-nom"><b>' + esc(j.nombre) + '</b>' + (cap ? '<em>Capitán</em>' : '') +
        '<span>Hcp ' + p + (r.thru ? ' · ' + r.thru + (r.thru === 1 ? ' hoyo' : ' hoyos') : ' · sin empezar') + '</span></div>' +
        '<div class="tc2-num"><div><b>' + (r.thru ? r.bruto : '–') + '</b><span>Bruto</span></div>' +
        '<div><b>' + (r.thru ? r.neto : '–') + '</b><span>Neto</span></div>' +
        '<div class="pt"><b>' + (r.thru ? r.pts : '–') + '</b><span>Puntos</span></div></div></div>';
      if (r.thru) h += '<table class="tc2-t">' + media(r, 0, 'Hoyo') + '</table><table class="tc2-t">' + media(r, 9, 'Hoyo') + '</table>' +
        '<div class="tc2-pie">' + (modo === 'pts' ? 'Total puntos' : 'Total ' + modo) + ' <b>' + tot + '</b>' +
        (modo !== 'pts' && r.thru ? ' · ' + signo(modo === 'bruto' ? r.vsPar : r.vsParNeto) + ' vs par' : '') + '</div>';
      h += '</section>';
    });
  });
  var ley = modo === 'pts'
    ? '<span class="h e">4+</span> 4 o más · <span class="h b">3</span> 3 pts · <span class="h p">2</span> 2 pts · <span class="h o">1</span> 1 pt · <span class="h d">0</span> 0 pts'
    : '<span class="h e">E</span> eagle o mejor · <span class="h b">B</span> birdie · <span class="h p">P</span> par · <span class="h o">+1</span> bogey · <span class="h d">+2</span> doble o peor';
  return h + nota('<div class="candado tc2-ley"><span>⛳</span><span>' + ley + '. Los puntitos arriba del número de hoyo son los golpes que recibe ese jugador.</span></div>');
}

function vistaJugadores() {
  var pre = E.jugadores.filter(esPrecargado).length;
  var h = '<div class="pila"><section class="card"><div class="sec-tit"><h2>Los jugadores</h2>' +
    '<span class="eyebrow">' + (E.jugadores.length - pre) + ' con acceso' + (pre ? ' · ' + pre + ' por reclamar' : '') + '</span></div>';
  if (!E.jugadores.length) h += '<p class="vacio">Todavía no se registró nadie.</p>';
  E.jugadores.forEach(function (j) {
    var t = acumulado('general').filter(function (a) { return String(a.jug.matricula) === String(j.matricula); })[0];
    h += '<div class="jug toca" data-acc="ver-jug" data-v="' + esc(j.matricula) + '">' + avatar(j) +
      '<span><span class="lb-nom' + claseTxt(j) + '">' + esc(j.nombre) +
      (SES && String(SES.matricula) === String(j.matricula) ? ' <span class="eyebrow">· vos</span>' : '') + '</span>' +
      '<span class="lb-meta">' + (esPrecargado(j) ? 'Sin reclamar' : 'Mat. ' + esc(j.matricula)) + ' · HCP ' + esc(j.handicap) + ' · ' + esc(nombreEquipo(j.equipo)) +
      (j.rol === 'admin' ? ' · organizador' : '') + (t && t.thru ? ' · ' + t.pts + ' pts' : '') + '</span></span>' +
      (yo() && String(yo().matricula) === String(j.matricula)
        ? '<button class="btn fin" data-acc="ir-perfil">Editar</button>'
        : ((SES || TEST) ? '<label class="subir chico" title="Cambiar la foto">📷<input type="file" accept="image/*" data-acc="ed-foto" data-mat="' +
            esc(j.matricula) + '"></label>' : '')) +
      '</div>';
  });
  if (esAdmin()) h += '<div class="acc"><button class="btn" data-acc="precargar">Cargar los perfiles de la gira</button></div>';
  h += '</section>' + bloqueConduccion();
  if (pre) h += nota('<div class="candado"><span>👤</span><span><b>Sin reclamar</b>: perfil precargado con el handicap y el equipo ' +
    'de la planilla de la gira. Cada uno lo hace suyo la primera vez que entra con su matrícula y el código del viaje, eligiéndose de la lista.</span></div>');
  if (esAdmin()) h += nota('<div class="candado"><span>🧾</span><span><b>Cargar los perfiles de la gira</b> crea a los 12 con su ' +
    'handicap y su equipo. Si ya están, les actualiza handicap y equipo sin duplicar a nadie.</span></div>');
  return h + nota('<div class="candado"><span>👆</span><span>Tocá a cualquiera para ver su perfil: handicap, equipo y cómo viene en cada cancha. ' +
    'Cada uno entra con su matrícula y el código del viaje.</span></div>') + '</div>';
}
/* Perfil de otro jugador, solo para mirar (Andres, 20/11). */
function vistaJugador() {
  var j = jugador(UI.verJug);
  if (!j) { UI.tab = 'jugadores'; return vistaJugadores(); }
  var src = fotoSrc(j, 320), h = '<div class="pila"><section class="card">' +
    '<div class="perfil-cab"><div class="perfil-foto' + claseEq(j) + '">' +
    (src ? '<img src="' + esc(src) + '" alt="">' : esc(inicial(j))) + '</div>' +
    '<div><h2 class="' + claseTxt(j).trim() + '">' + esc(j.nombre) + '</h2>' +
    '<div class="lb-meta">' + (j.apodo ? esc(j.apodo) + ' · ' : '') + 'HCP ' + esc(j.handicap) + ' · ' + esc(nombreEquipo(j.equipo)) +
    (E.equipos && E.equipos[j.equipo] && String(E.equipos[j.equipo].capitan) === String(j.matricula) ? ' · capitán' : '') + '</div></div></div>' +
    '<div class="escudo-eq' + claseEq(j) + '"><img src="' + esc(ESCUDOS[j.equipo === 'azul' ? 'azul' : 'rojo']) + '" alt="" loading="lazy">' +
    '<span>' + esc(nombreEquipo(j.equipo)) + '</span></div></section>' +
    '<section class="card"><div class="sec-tit"><h2>Cancha por cancha</h2><span class="eyebrow">Stableford</span></div>';
  E.canchas.forEach(function (c) {
    if (c.formato === 'scramble') return;
    var r = calc(c, j), hc = hcpCanchaCargado(c.id, j) ? fmtNum(hcpCancha(c.id, j)) : '–';
    h += '<div class="jug"><span class="av">' + esc(etiquetaCancha(c).charAt(0)) + '</span>' +
      '<span><span class="lb-nom">' + esc(etiquetaCancha(c)) + '</span><span class="lb-meta">HCP de cancha ' + hc +
      (r.thru ? ' · ' + r.thru + ' hoyos · bruto ' + r.bruto : ' · sin jugar') + '</span></span>' +
      '<span class="lb-val"><b>' + (r.thru ? r.pts : '–') + '</b><span>puntos</span></span></div>';
  });
  return h + '</section><div class="acc"><button class="btn" data-acc="tab" data-v="jugadores">← Todos los jugadores</button></div></div>';
}

function vistaCanchas() {
  var admin = !!yo();
  var h = '<div class="pila">';
  if (!admin) h += nota('<div class="candado solo"><span>🔒</span><span>Las canchas las carga el organizador. Acá las ves como quedaron.</span></div>');
  var faltan = E.canchas.filter(function (c) { return !c.confirmada; });
  if (faltan.length) h += '<div class="aviso"><span>⚠️</span><span><b>Falta' + (faltan.length > 1 ? 'n ' : ' ') + faltan.length + ' tarjeta' + (faltan.length > 1 ? 's' : '') + '.</b> ' +
    faltan.map(function (c) { return esc(c.nombre) + ' (par ' + c.par.reduce(function (m, n) { return m + n; }, 0) + ' provisorio)'; }).join(' y ') +
    '. El par y el índice de cada hoyo definen los netos y los puntos.</span></div>';

  E.canchas.forEach(function (c) {
    var totPar = c.par.reduce(function (m, n) { return m + (Number(n) || 0); }, 0);
    var abierta = UI.editando === c.id;
    h += '<section class="card"><div class="sec-tit"><h2>' + esc(c.nombre) + '</h2>' +
      '<span class="pin' + (c.confirmada ? '' : ' recibe') + '">par ' + totPar + (c.confirmada ? ' · oficial' : ' · provisorio') + '</span></div>' +
      '<div class="grid2"><div class="campo"><label for="c-' + c.id + '">Cancha</label>' +
      '<input id="c-' + c.id + '" type="text" value="' + esc(c.nombre) + '" data-acc="ed-cancha" data-v="' + c.id + '"' + (admin ? '' : ' disabled') + '></div></div>' +
      '<div class="acc" style="padding-top:0"><button class="btn fin" data-acc="abrir-cancha" data-v="' + c.id + '">' +
      (abierta ? '▲ Ocultar los 18 hoyos' : '▼ Ver y editar los 18 hoyos') + '</button></div>';
    var oficiales = TARJETAS_OFICIALES[c.id];
    if (admin && oficiales) {
      h += '<div class="grid2" style="grid-template-columns:repeat(' + oficiales.length + ',1fr);gap:8px">' +
        oficiales.map(function (t, k) {
          return '<button class="pr-op" data-acc="preset" data-v="' + c.id + '" data-i="' + k +
            '" aria-pressed="' + mismaTarjeta(c, t) + '">' + esc(t.etiqueta) +
            '<i>' + esc(t.detalle) + '</i></button>';
        }).join('') + '</div>' +
        nota('<div class="candado"><span>⛳</span><span><b>' + esc(c.nombre) + ':</b> ' + (oficiales.length > 1
          ? 'tiene tres nueves y se juegan combinados de a dos. Elegí la combinación del día y ' +
            'se cargan los 18 pares e índices de la tarjeta del club.'
          : 'el botón carga los 18 pares e índices de la tarjeta del club.') + '</span></div>');
    }
    if (abierta) {
      h += '<div class="hoyo-ed" style="padding-bottom:8px"><span></span><span class="eyebrow">Par</span><span class="eyebrow">HCP hoyo</span></div>';
      for (var i = 0; i < 18; i++) {
        h += '<div class="hoyo-ed"><span>' + (i + 1) + '</span>' +
          '<input type="number" min="3" max="6" value="' + c.par[i] + '" data-acc="ed-par" data-v="' + c.id + '" data-i="' + i + '" aria-label="Par hoyo ' + (i + 1) + '"' + (admin ? '' : ' disabled') + '>' +
          '<input type="number" min="1" max="18" value="' + c.si[i] + '" data-acc="ed-si" data-v="' + c.id + '" data-i="' + i + '" aria-label="Índice hoyo ' + (i + 1) + '"' + (admin ? '' : ' disabled') + '></div>';
      }
      if (admin) h += '<div class="acc"><button class="btn' + (c.confirmada ? '' : ' pri') + '" data-acc="confirmar" data-v="' + c.id + '">' +
        (c.confirmada ? '✓ Tarjeta oficial' : 'Marcar como tarjeta oficial') + '</button>' +
        '</div>' + nota('<div class="candado"><span>📋</span><span>El índice de cada hoyo va del 1 al 18: el <b>1</b> es el más difícil, ' +
        'y es donde se dan los primeros golpes de handicap.</span></div>');
    }
    if (c.formato !== 'scramble') {
      h += '<div class="sec-tit" style="padding-top:12px"><h2 style="font-size:16px">Handicap de cancha del día</h2></div><div class="hc-lista">' +
        E.jugadores.slice().sort(function (a, b) { return (a.equipo || '').localeCompare(b.equipo || '') || String(a.nombre).localeCompare(String(b.nombre)); })
        .map(function (j) {
          var o = E.hcpCancha && E.hcpCancha[c.id], v = o && o[String(j.matricula)] != null ? o[String(j.matricula)] : '';
          return '<label class="hc-fila"><span class="' + claseTxt(j).trim() + '">' + esc(nombreCorto(j.nombre)) + '</span>' +
            '<input type="text" inputmode="decimal" value="' + esc(v) + '" placeholder="' + esc(j.handicap) + '" data-acc="ed-hcp-cancha" data-v="' + c.id + '" data-i="' + esc(j.matricula) + '"' + (admin ? '' : ' disabled') + '></label>';
        }).join('') + '</div>' +
        nota('<div class="candado"><span>🏷️</span><span>El que figura en la tarjeta del club ese día (ajustado por slope). Vacío: se usa el del perfil (en gris). ' +
        'En el match, el de menor handicap de los cuatro juega en 0 y los demás reciben el <b>85% de la diferencia</b>, redondeado. El Stableford usa el handicap de cancha completo.</span></div>');
    }
    h += nota('<div class="candado"><span>🎛️</span><span><b>' + esc(etiquetaCancha(c)) + '</b> (' + esc(fechaCancha(c)) + '): la modalidad ' +
      'de equipos (' + (FORMATOS[c.formato] || 'sin definir') + ') se elige en la pestaña <b>Ryder</b>.</span></div>');
    h += '</section>';
  });

  if (admin) h += '<section class="card"><div class="sec-tit"><h2>El torneo</h2></div>' +
    '<div class="grid2"><div class="campo"><label for="t-nom">Nombre</label>' +
    '<input id="t-nom" type="text" value="' + esc(E.torneo.nombre) + '" data-acc="ed-torneo" data-v="nombre"></div>' +
    '<div class="campo"><label for="t-sede">Sede</label>' +
    '<input id="t-sede" type="text" value="' + esc(E.torneo.sede) + '" data-acc="ed-torneo" data-v="sede"></div></div>' +
    '<div class="grid2"><div class="campo"><label for="t-azul">Equipo azul</label>' +
    '<input id="t-azul" type="text" value="' + esc(nombreEquipo('azul')) + '" data-acc="ed-eq" data-v="azul"></div>' +
    '<div class="campo"><label for="t-rojo">Equipo rojo</label>' +
    '<input id="t-rojo" type="text" value="' + esc(nombreEquipo('rojo')) + '" data-acc="ed-eq" data-v="rojo"></div></div>' +
    '<div class="acc"><button class="btn" data-acc="exportar">Descargar planilla (CSV)</button>' +
    '<button class="btn fin peli" data-acc="reset">Borrar todas las tarjetas</button></div></section>' + panelReinicio();
  return h + '</div>';
}

function bloquePedidos() {
  var h = '<section class="card"><div class="sec-tit"><h2>Contraseñas olvidadas</h2>' +
    '<span class="eyebrow">' + (PEDIDOS ? PEDIDOS.length + ' pendiente' + (PEDIDOS.length === 1 ? '' : 's') : 'organizador') + '</span></div>';
  if (PEDIDOS && PEDIDOS.length) {
    PEDIDOS.forEach(function (p) {
      h += '<div class="jug"><span class="av">🔑</span>' +
        '<span><span class="lb-nom">' + esc(p.nombre) + '</span>' +
        '<span class="lb-meta">Matrícula ' + esc(p.matricula) + ' · vence en ' + p.minutos + ' min</span></span>' +
        '<span class="codigo">' + esc(p.codigo) + '</span></div>';
    });
  } else if (PEDIDOS) {
    h += '<p class="vacio">No hay pedidos pendientes.</p>';
  }
  return h + '<div class="acc"><button class="btn" data-acc="ver-pedidos">' +
    (PEDIDOS ? 'Actualizar' : 'Ver pedidos de contraseña') + '</button>' +
    '</div></section>' + nota('<div class="candado"><span>🔑</span><span>Cuando alguien se olvida el PIN te llega un código por mail y aparece acá. ' +
    'Se lo pasás y con eso él pone uno nuevo.</span></div>');
}

/* Escudo debajo de la foto: cada equipo con el suyo (Andres, 25/11):
   azul = Europe 2026, rojo = USA 2026. El marco y el nombre van del color del equipo. */
var ESCUDOS = { azul: 'escudo-europe.webp', rojo: 'escudo-usa.webp' };
function vistaPerfil() {
  var y = yo();
  if (!y) return '<p class="vacio">Cargando…</p>';
  var medal = hcpJuego(y);          // Medal Play Neto: handicap completo
  var match = ph(y);                // Match de la Ryder: el 85% de la casa
  var real = SES ? jugador(SES.matricula) || (PROD && (PROD.jugadores || []).filter(function (j) {
    return String(j.matricula) === String(SES.matricula); })[0]) : null;
  var sesion = SES ? '<section class="card sesion-cab"><span>Sesión iniciada' +
    (real ? ' como <b>' + esc(nombreCorto(real.nombre)) + '</b>' : '') + '</span>' +
    '<button class="btn" data-acc="salir">Cerrar sesión</button></section>' : '';
  return '<div class="pila">' + sesion + bloqueInstalar() + '<section class="card">' +
    '<div class="perfil-cab"><div class="perfil-foto' + claseEq(y) + '">' +
    (fotoSrc(y, 320) ? '<img src="' + esc(fotoSrc(y, 320)) + '" alt="">' : esc(inicial(y))) + '</div>' +
    '<div><h2 class="' + claseTxt(y).trim() + '">' + esc(y.nombre) + '</h2>' +
    '<div class="lb-meta">Matrícula ' + esc(y.matricula) + ' · HCP ' + esc(y.handicap) +
    ' · ' + esc(nombreEquipo(y.equipo)) + '</div>' +
    '<div class="fotos">' +
    '<label class="subir">🖼️ Galería<input type="file" accept="image/*" data-acc="ed-foto"></label>' +
    '<label class="subir">📷 Cámara<input type="file" accept="image/*" capture="environment" data-acc="ed-foto"></label>' +
    (fotoSrc(y, 320) ? '<button class="btn fin" data-acc="quitar-foto">Quitar</button>' : '') +
    '</div></div></div>' +
    '<div class="escudo-eq' + claseEq(y) + '">' +
    '<img src="' + esc(ESCUDOS[y.equipo === 'azul' ? 'azul' : 'rojo']) + '" alt="' +
    esc(nombreEquipo(y.equipo)) + '" loading="lazy">' +
    '<span>' + esc(nombreEquipo(y.equipo)) + '</span></div>' +
    '<div class="grid2">' +
    '<div class="campo"><label for="p-nom">Nombre</label><input id="p-nom" type="text" value="' + esc(y.nombre) + '" data-acc="ed-perfil" data-v="nombre"></div>' +
    '<div class="campo"><label for="p-hcp">Handicap</label><input id="p-hcp" type="text" inputmode="decimal" value="' + esc(y.handicap) + '" data-acc="ed-perfil" data-v="handicap"></div>' +
    '<div class="campo"><label for="p-club">Club</label><input id="p-club" type="text" value="' + esc(y.club) + '" placeholder="opcional" data-acc="ed-perfil" data-v="club"></div>' +
    '<div class="campo"><label for="p-apo">Apodo</label><input id="p-apo" type="text" value="' + esc(y.apodo || '') + '" placeholder="opcional" data-acc="ed-perfil" data-v="apodo"></div></div>' +
    '<div class="grid2" style="grid-template-columns:1fr"><div class="campo"><label>Equipo</label>' +
    '<div class="pick-eq"><button class="a" data-acc="mi-equipo" data-v="azul" aria-pressed="' + (y.equipo === 'azul') + '">' + esc(nombreEquipo('azul')) + '</button>' +
    '<button class="r" data-acc="mi-equipo" data-v="rojo" aria-pressed="' + (y.equipo === 'rojo') + '">' + esc(nombreEquipo('rojo')) + '</button></div></div></div>' +
    nota('<div class="candado"><span>📊</span><span><b>Stableford y medal:</b> cada día jugás con tu <b>handicap de cancha</b> ' +
    '(el de la tarjeta del club) completo. Si todavía no está cargado, vale el de tu perfil.</span></div>') +
    nota('<div class="candado"><span>⚔️</span><span><b>Match de la Ryder:</b> el de menor handicap de cancha de la línea juega en 0 ' +
    'y los demás reciben el <b>' + Math.round(ALLOWANCE * 100) + '% de la diferencia</b>, redondeado. ' +
    'Los golpes caen en los hoyos de menor índice.</span></div>') +
    '</section>' +
    (TEST ? '' : bloqueAvisos()) +
    '<section class="card"><div class="sec-tit"><h2>Tu acceso</h2></div>' +
    '<div class="grid2"><div class="campo"><label for="p-pass">Cambiar contraseña</label>' +
    '<input id="p-pass" type="password" inputmode="numeric" maxlength="4" placeholder="4 números" data-acc="ed-pass"></div></div>' +
    nota('<div class="candado" style="border-top:0"><span>🔒</span><span>Con sesión podés cargar y corregir cualquier línea, ' +
    'las canchas y los equipos.' + (esAdmin() ? ' Como organizador, además cargás los perfiles y ves los pedidos de contraseña.' : '') + '</span></div>') +
    '<div class="acc"><button class="btn" data-acc="salir">Cerrar sesión en este celular</button></div></section>' +
    (esAdmin() && !TEST ? bloquePedidos() : '') +
    '<button class="btn-analisis" data-acc="tab" data-v="analisis"><span>🔍</span><span><b>Análisis de mejoras</b>' +
    '<small>Todo lo que se puede mejorar de la app, por prioridad</small></span><i>→</i></button></div>';
}

/* ============ análisis de mejoras ============
   Lo que se puede mejorar de la app, ordenado por urgencia. Se abre desde el
   perfil. Revisión del 20/11/2026 sobre la v89, con la planilla real a la vista
   y probando la app en un celular de 360 px. Para actualizarlo alcanza con
   tocar esta lista. */
var ANALISIS_FECHA = '20/11/2026 · v93';
var ANALISIS = [
  { grupo: 'Antes del viernes 27', items: [
    { t: 'Solo 1 de los 12 entró a la app', demo: 'faltan', tam: 'chico',
      hoy: 'En la planilla real hay 11 perfiles sin reclamar: el único con acceso sos vos. Sin entrar, nadie puede anotar ni ver su línea en vivo.',
      prop: 'Mandar por WhatsApp el link con la matrícula de cada uno y el código del viaje, y pedir que entren antes del jueves. La app puede mostrarle al organizador quién falta.' },
    { t: 'Faltan las líneas y el handicap de cancha de las 4 canchas', demo: 'hcpfalta', tam: 'chico',
      hoy: 'Hoy hay 0 líneas armadas y 0 handicaps de cancha cargados. Sin el handicap de cancha, la app reparte golpes con el handicap del perfil, que no es el de la tarjeta del club.',
      prop: 'Cargarlos la noche anterior a cada cancha. Y que Cargar avise en rojo "falta el handicap de cancha de X" en vez de usar el del perfil en silencio.' },
    { t: 'El botón "Info del viaje" tapa la carga', demo: 'tapa', tam: 'chico',
      hoy: 'A 360 px el botón flotante queda encima de "Hoyo 2 →" y del + de la última fila. En testeo, los botones de escenario tapan los + de tres jugadores.',
      prop: 'Esconder los botones flotantes en la pestaña Cargar (o subirlos a la cabecera). Es la pantalla que más se va a usar en la cancha.' },
    { t: '"Todo a cero" lo puede tocar cualquiera', demo: 'cero', tam: 'chico',
      hoy: 'Con un solo "Aceptar", cualquiera con sesión borra los golpes y las líneas de las 4 canchas para todos. No hay forma de volver atrás.',
      prop: 'Durante el torneo, que borrar todo sea solo del organizador o pida escribir BORRAR. Y antes de borrar, guardar una copia en una hoja Respaldo.' },
    { t: 'Avisos de birdies: hay 1 solo celular anotado', tam: 'chico',
      hoy: 'El backend manda bien los avisos, pero solo tu celular los recibe.',
      prop: 'Incluirlo en el mensaje de WhatsApp: Perfil → Activar avisos. En iPhone hay que agregar la app a la pantalla de inicio primero.' }
  ]},
  { grupo: 'Carga de golpes', items: [
    { t: 'Los botones + y − son chicos para la cancha', demo: 'botones', tam: 'chico',
      hoy: 'En Cargar miden 40 px y están a un dedo del número. Con guante, al sol o caminando es fácil errarle o tocar dos veces.',
      prop: 'Llevarlos a 52 px (como en la tarjeta individual), separarlos un poco más y que el celular vibre en cada toque para confirmar.' },
    { t: 'Cargar cuatro números con + y − lleva muchos toques', demo: 'teclado', tam: 'mediano',
      hoy: 'Cada jugador arranca en el par y se sube o se baja de a uno: un 7 en un par 4 son cuatro toques, y en la línea son cuatro jugadores por hoyo.',
      prop: 'Tocando el número, que se abra una fila con 2 a 9 para elegir de un toque. El + y − quedan para corregir.' },
    { t: 'Pasar de hoyo es manual', demo: 'auto', tam: 'chico',
      hoy: 'Con los cuatro golpes cargados igual hay que tocar "Hoyo 2 →", y ese botón queda abajo, tapado por "Info del viaje".',
      prop: 'Cuando está toda la línea cargada, pasar solo al hoyo siguiente después de 2 segundos (con un cartel "volver" por si fue sin querer).' },
    { t: 'Deshacer el último golpe', demo: 'deshacer', tam: 'chico',
      hoy: 'Si tocás + de más en el jugador equivocado, hay que darse cuenta y corregirlo a mano. Con cuatro tarjetas en la misma pantalla pasa seguido.',
      prop: 'Después de cada toque, un cartel abajo "Santiago 6 · deshacer" durante 4 segundos.' },
    { t: 'Sin señal: los golpes pendientes se ven poco', demo: 'senal', tam: 'chico',
      hoy: 'Si no hay señal, los golpes se guardan en el celular y suben solos después (eso anda bien). Pero solo lo dice una barra arriba, que queda fuera de la vista al bajar a cargar.',
      prop: 'Marcar en los puntitos de los hoyos cuáles todavía no subieron (un punto naranja), al lado de donde se carga.' },
    { t: 'Quién puede anotar en cada línea', tam: 'chico',
      hoy: 'Hoy cualquiera con sesión puede anotar en cualquier línea, no solo en la suya.',
      prop: 'Si van a anotar solo los de la misma línea, se limita a eso y el resto la ve en vivo sin poder tocarla. Conviene decidirlo cuando lo prueben juntos.' }
  ]},
  { grupo: 'Estética y lectura al sol', items: [
    { t: 'Textos grises y chicos', demo: 'contraste', tam: 'chico',
      hoy: 'Los rótulos (HCP cancha 14 · recibe 0, PAR, HCP, los títulos de cada tarjeta) van en gris claro y entre 10 y 12 px. Al sol casi no se leen.',
      prop: 'Pasar el gris a uno más oscuro y no bajar de 13 px en nada que haya que leer en la cancha.' },
    { t: 'En Cargar, lo importante queda abajo', demo: 'arriba', tam: 'mediano',
      hoy: 'El cartel del estado del match ocupa media pantalla arriba y los jugadores para cargar quedan abajo, cerca de los botones flotantes.',
      prop: 'Achicar el estado del match a una franja de una línea arriba ("Team USA 2 arriba · hoyo 6") y dejar los cuatro jugadores en el centro de la pantalla.' },
    { t: 'Modo sol: un botón de alto contraste', demo: 'modosol', tam: 'chico',
      hoy: 'Fondo celeste grisáceo, tarjetas blancas y textos grises: lindo a la sombra, flojo con el sol de frente.',
      prop: 'Un botón ☀️ que pasa todo a blanco puro, negro puro y letra un 15% más grande. Se queda prendido en ese celular.' },
    { t: 'Cada fila de jugador dice demasiado', demo: 'fila', tam: 'chico',
      hoy: 'Nombre, HCP de cancha, cuántos recibe, la etiqueta "un golpe" y el neto: a 360 px la línea de abajo se parte en dos o tres renglones.',
      prop: 'Dejar nombre y un punto por cada golpe que recibe en el hoyo (● o ●●). El detalle del handicap, en la tarjeta del partido.' }
  ]},
  { grupo: 'Reglas y cálculos', items: [
    { t: 'El perfil explica una regla vieja', tam: 'chico', hecho: true,
      hoy: 'Decía "Match 14: el 85% de tu handicap" y que nadie toca la tarjeta de otro. La regla de hoy es el 85% de la diferencia de handicaps de cancha, y cualquiera con sesión edita todo.',
      prop: 'Arreglado en la v89: el perfil muestra la regla actual.' },
    { t: 'La tabla individual arranca en Medal neto', demo: 'medal', tam: 'chico',
      hoy: 'La gira se juega Stableford y la Ryder le da 3 puntos al equipo con más Stableford, pero la pestaña Medal abre en Medal neto.',
      prop: 'Abrir en Stableford y dejar Medal neto y Bruto como alternativas.' },
    { t: 'Stableford por equipo no dice quién se lleva los 3 puntos', demo: 'stbl', tam: 'chico',
      hoy: 'En Ryder → General figura "Team USA 655 · terminado · 697 Team Europe". Hay que hacer la cuenta para saber quién ganó y por cuánto.',
      prop: 'Decirlo en grande: "Team Europe +42 · se lleva los 3 puntos", con la diferencia proyectada mientras se juega.' },
    { t: 'Four-ball: el hoyo se define antes de cargar a los cuatro', demo: 'levanto', tam: 'mediano',
      hoy: 'Con un jugador cargado por lado el hoyo ya cuenta (sirve para el que levanta). Mientras el anotador carga de a uno, el match se mueve antes de tiempo.',
      prop: 'Botón "levantó" en cada jugador, y que el hoyo cuente cuando están los cuatro cargados o marcados.' },
    { t: 'Cambiar una línea con golpes ya cargados', tam: 'chico',
      hoy: 'En foursome y scramble la tarjeta es de la línea, no de los jugadores. Si se cambian los jugadores de una línea ya empezada, la tarjeta pasa a los nuevos.',
      prop: 'Si la línea ya tiene golpes, avisar antes de cambiarla.' }
  ]},
  { grupo: 'Seguridad y datos', items: [
    { t: 'Con el código del viaje se puede entrar como otro', tam: 'chico',
      hoy: 'Se entra con la matrícula y un código igual para todos. Las matrículas se pueden leer sin entrar y el repo es público: el que tenga el código puede entrar como cualquiera.',
      prop: 'No mandar las matrículas en el estado que se lee sin sesión, y limitar los intentos fallidos por celular.' },
    { t: 'Quién cambió qué', demo: 'quien', tam: 'mediano',
      hoy: 'Como cualquiera edita todo, si un golpe aparece cambiado no hay forma de saber quién fue sin abrir la hoja Log.',
      prop: 'Mostrar en cada tarjeta "último cambio: Fulano 14:32" y una lista de cambios recientes. Resuelve discusiones en el momento.' }
  ]},
  { grupo: 'Pantalla', items: [
    { t: 'Pestañas chicas y pegadas', demo: 'pestanas', tam: 'mediano',
      hoy: 'Son 6 pestañas en letra de 10 px. A 360 px "TARJETAS JUGADORES CANCHAS" quedan pegadas y al sol cuestan.',
      prop: 'Dejar 4: Cargar, Ryder, Medal y Más (con Tarjetas, Jugadores y Canchas adentro), en letra más grande.' },
    { t: 'Medal repite el marcador de la Ryder', tam: 'chico',
      hoy: 'Arriba de la tabla individual vuelve a estar el marcador de la Ryder. En un celular de 360 px el primer puesto recién aparece al 66% de la pantalla.',
      prop: 'En Medal, el marcador de la Ryder en una franja de una línea. La tabla arranca en la primera pantalla.' },
    { t: 'Testeo aparece dos veces', tam: 'chico',
      hoy: 'Está el chip 🧪 Testeo en la cabecera y además el botón flotante. En el torneo ninguno de los dos hace falta a la vista.',
      prop: 'Dejar solo uno y pasarlo al perfil cuando arranque la gira.' }
  ]},
  { grupo: 'Velocidad', items: [
    { t: 'El escudo pesa 204 KB', tam: 'chico',
      hoy: 'escudo.png pesa 204 KB y el ícono grande 150 KB: entre los dos, más que todo el código de la app comprimido (80 KB). Con señal de cancha se nota en la primera carga.',
      prop: 'Pasarlos a WebP o a un PNG optimizado: quedan en 20 a 30 KB cada uno y se ven igual.' },
    { t: 'Cada golpe relee toda la planilla', tam: 'mediano',
      hoy: 'Con 12 celulares preguntando cada 12 segundos y cada golpe releyendo todas las hojas, en los picos puede tardar varios segundos en subir o quedar en la cola.',
      prop: 'Guardar en memoria la configuración y los jugadores, y devolver solo lo que cambió. Igual la cola guarda todo en el celular y no se pierde nada.' }
  ]},
  { grupo: 'Para después del torneo', items: [
    { t: 'Compartir el marcador por WhatsApp', demo: 'compartir', tam: 'mediano',
      hoy: 'Para mandar cómo va la Ryder al grupo hay que sacar captura y recortarla.',
      prop: 'Un botón "Compartir" que arma una imagen prolija con el marcador y los partidos del día y abre WhatsApp.' },
    { t: 'Resumen final y premios', demo: 'premios', tam: 'mediano',
      hoy: 'Al terminar hay que armar a mano quién ganó qué.',
      prop: 'Una pantalla final con el resultado de la Ryder, el mejor Stableford de cada cancha, más birdies, el MVP de cada equipo y la descarga de todo en Excel.' }
  ]}
];
/* Ejemplos de antes y después para el análisis: maquetas en HTML, solo para mirar
   (no tienen data-acc, así que tocarlas no hace nada). */
function mkFila(nombre, cls, sub, num, grande, golpes) {
  return '<div class="mk-fila' + (grande ? ' g' : '') + '"><div class="mk-q"><b class="' + cls + '">' + nombre + '</b>' +
    (sub ? '<i>' + sub + '</i>' : '') + '</div>' + (golpes ? '<span class="mk-pts">' + golpes + '</span>' : '') +
    '<span class="mk-rd">−</span><span class="mk-num">' + num + '</span><span class="mk-rd">+</span></div>';
}
function mkTel(cuerpo, extra) { return '<div class="mk-tel' + (extra ? ' ' + extra : '') + '">' + cuerpo + '</div>'; }
var DEMOS = {
  tapa: function () {
    var filas = mkFila('Lucas', 'txt-rojo', 'HCP 14 · recibe 0', 4) + mkFila('Tobías', 'txt-azul', 'HCP 30 · recibe 14', 5);
    return [mkTel(filas + '<div class="mk-nav"><span>← Hoyo 1</span><span class="pri">Hoyo 2 →</span></div>' +
      '<div class="mk-flota">🧳 Info del viaje</div>'),
      mkTel(filas + '<div class="mk-nav"><span>← Hoyo 1</span><span class="pri">Hoyo 2 →</span></div>' +
      '<div class="mk-flota chica">🧳</div>')];
  },
  cero: function () {
    return [mkTel('<div class="mk-dlg"><p>Se borran los golpes y las líneas de las 4 canchas, para todos. ¿Seguimos?</p>' +
      '<div class="mk-dlg-b"><span>Cancelar</span><span class="pri">Aceptar</span></div></div>'),
      mkTel('<div class="mk-dlg"><p><b>Esto borra el torneo entero.</b> Queda una copia en la hoja Respaldo.</p>' +
      '<p class="mk-chico">Escribí BORRAR para seguir</p><div class="mk-inp">BORR|</div>' +
      '<div class="mk-dlg-b"><span>Cancelar</span><span class="off">Borrar todo</span></div></div>')];
  },
  botones: function () {
    return [mkTel(mkFila('Santiago', 'txt-rojo', 'HCP 32 · recibe 15', 6) + mkFila('Andrés', 'txt-azul', 'HCP 17 · recibe 3', 5)),
            mkTel(mkFila('Santiago', 'txt-rojo', '', 6, true, '●') + mkFila('Andrés', 'txt-azul', '', 5, true, ''), 'mk-vibra')];
  },
  teclado: function () {
    var nums = '';
    for (var k = 2; k <= 9; k++) nums += '<span class="' + (k === 7 ? 'sel' : '') + '">' + k + '</span>';
    return [mkTel(mkFila('Santiago', 'txt-rojo', 'par 4 → 7: cuatro toques en el +', 4) +
      '<div class="mk-toques">＋ ＋ ＋ ＋ <small>y el riesgo de pasarse</small></div>'),
      mkTel(mkFila('Santiago', 'txt-rojo', 'tocás el número…', 7, true) + '<div class="mk-tecla">' + nums + '</div>' +
      '<div class="mk-toques ok">… y elegís. Un toque.</div>')];
  },
  auto: function () {
    var filas = mkFila('Lucas', 'txt-rojo', '', 4, true) + mkFila('Santiago', 'txt-rojo', '', 6, true) +
      mkFila('Andrés', 'txt-azul', '', 5, true) + mkFila('Tobías', 'txt-azul', '', 5, true);
    return [mkTel(filas + '<div class="mk-nav"><span>← Hoyo 1</span><span class="pri">Hoyo 2 →</span></div>'),
            mkTel(filas + '<div class="mk-toast">✓ Línea completa · pasando al hoyo 3 <u>volver</u></div>')];
  },
  contraste: function () {
    return [mkTel('<div class="mk-sol"><span class="mk-eb gris">Línea 2 · Acantilados</span><b>1</b>' +
      '<span class="mk-eb gris">Par 4 · HCP 3</span><span class="mk-eb gris">HCP cancha 14 · recibe 0</span></div>', 'mk-brillo'),
      mkTel('<div class="mk-sol"><span class="mk-eb osc">Línea 2 · Acantilados</span><b>1</b>' +
      '<span class="mk-eb osc">Par 4 · HCP 3</span><span class="mk-eb osc">Recibe 0</span></div>', 'mk-brillo')];
  },
  arriba: function () {
    var filas = mkFila('Lucas', 'txt-rojo', '', 4, true) + mkFila('Santiago', 'txt-rojo', '', 6, true);
    return [mkTel('<div class="mk-match"><small>TEAM USA</small><b>2 arriba</b><small>hoyo 6 · quedan 12</small></div>' +
      '<div class="mk-hoyo">7</div>' + filas),
      mkTel('<div class="mk-franja">Team USA <b>2 arriba</b> · hoyo 6</div><div class="mk-hoyo">7 <small>Par 4 · HCP 3</small></div>' +
      filas + mkFila('Andrés', 'txt-azul', '', 5, true) + mkFila('Tobías', 'txt-azul', '', 5, true))];
  },
  fila: function () {
    return [mkTel(mkFila('Santiago', 'txt-rojo', 'HCP cancha 32 · recibe 15 · <span class="mk-pill">un golpe</span> · neto 5', 6)),
            mkTel(mkFila('Santiago', 'txt-rojo', '', 6, true, '●') + '<p class="mk-chico">● = recibe un golpe en este hoyo</p>')];
  },
  medal: function () {
    var chips = function (sel) {
      return '<div class="mk-chips">' + ['Medal neto', 'Bruto', 'Stableford'].map(function (x) {
        return '<span class="' + (x === sel ? 'sel' : '') + '">' + x + '</span>'; }).join('') + '</div>';
    };
    return [mkTel(chips('Medal neto') + '<div class="mk-lb"><span>1 Viboud</span><b>211</b></div><div class="mk-lb"><span>2 Arizu</span><b>212</b></div>'),
            mkTel(chips('Stableford') + '<div class="mk-lb"><span>1 Arizu</span><b>38 pts</b></div><div class="mk-lb"><span>2 Viboud</span><b>36 pts</b></div>')];
  },
  levanto: function () {
    return [mkTel(mkFila('Lucas', 'txt-rojo', '', 4, true) + mkFila('Santiago', 'txt-rojo', '', '–', true) +
      mkFila('Andrés', 'txt-azul', '', 5, true) + mkFila('Tobías', 'txt-azul', '', '–', true) +
      '<div class="mk-toast mal">Hoyo ya decidido: gana Team USA</div>'),
      mkTel(mkFila('Lucas', 'txt-rojo', '', 4, true) + '<div class="mk-fila g"><div class="mk-q"><b class="txt-rojo">Santiago</b></div>' +
      '<span class="mk-lev">levantó</span></div>' + mkFila('Andrés', 'txt-azul', '', 5, true) + mkFila('Tobías', 'txt-azul', '', '–', true) +
      '<div class="mk-toast">Falta Tobías para cerrar el hoyo</div>')];
  },
  quien: function () {
    return [mkTel(mkFila('Lucas', 'txt-rojo', '', 5, true) + '<p class="mk-chico">¿Quién puso el 5? Hay que abrir la planilla.</p>'),
            mkTel(mkFila('Lucas', 'txt-rojo', '', 5, true) + '<p class="mk-chico">✎ Cargó <b>Ini</b> a las 14:32 · antes decía 4</p>')];
  },
  pestanas: function () {
    var t = function (xs, g) { return '<div class="mk-tabs' + (g ? ' g' : '') + '">' + xs.map(function (x, k) {
      return '<span class="' + (k === 0 ? 'sel' : '') + '">' + x + '</span>'; }).join('') + '</div>'; };
    return [mkTel(t(['CARGAR', 'RYDER', 'MEDAL', 'TARJETAS', 'JUGADORES', 'CANCHAS'])),
            mkTel(t(['Cargar', 'Ryder', 'Medal', 'Más ▾'], true))];
  },
  faltan: function () {
    var js = [['Benve', 1], ['Mati', 0], ['Sebas', 0], ['Luqui', 0], ['Toba', 0], ['Nari', 0]];
    return [mkTel('<p class="mk-chico">Jugadores: "11 por reclamar". ¿Cuáles? Hay que ir uno por uno.</p>' +
      '<div class="mk-lb"><span>Toba</span><b class="mk-gris">sin reclamar</b></div><div class="mk-lb"><span>Mati</span><b class="mk-gris">sin reclamar</b></div>'),
      mkTel('<div class="mk-franja">1 de 12 entraron</div>' + js.map(function (x) {
        return '<div class="mk-lb"><span>' + (x[1] ? '✅ ' : '⭕ ') + x[0] + '</span><b class="' + (x[1] ? 'mk-ok' : 'mk-wa') + '">' +
          (x[1] ? 'adentro' : 'mandar link') + '</b></div>'; }).join(''))];
  },
  hcpfalta: function () {
    return [mkTel(mkFila('Tobías', 'txt-azul', 'HCP 30 · recibe 14', 5) + '<p class="mk-chico">Usa el 30 del perfil y nadie se entera.</p>'),
      mkTel('<div class="mk-toast mal">⚠️ Falta el handicap de cancha de Tobías: se usa el del perfil (30)</div>' +
      mkFila('Tobías', 'txt-azul', 'HCP perfil 30 · recibe 14', 5, true))];
  },
  deshacer: function () {
    var f = mkFila('Lucas', 'txt-rojo', '', 4, true) + mkFila('Santiago', 'txt-rojo', '', 7, true);
    return [mkTel(f + '<p class="mk-chico">¿Fue 6 o 7? Hay que acordarse y tocar −.</p>'),
            mkTel(f + '<div class="mk-snack">Santiago <b>7</b> <u>deshacer</u></div>')];
  },
  senal: function () {
    var d = function (marcar) { var h = '<div class="mk-dots">'; for (var k = 1; k <= 9; k++)
      h += '<span class="' + (k < 6 ? 'ok' : '') + (marcar && (k === 4 || k === 5) ? ' pend' : '') + '">' + k + '</span>'; return h + '</div>'; };
    return [mkTel('<p class="mk-chico" style="margin-top:30px">(la barra "2 golpes sin subir" quedó arriba, fuera de la vista)</p>' + d(false)),
            mkTel('<p class="mk-chico" style="margin-top:20px">📴 Sin señal · <b>4 y 5</b> esperan para subir</p>' + d(true))];
  },
  modosol: function () {
    return [mkTel('<div class="mk-cel">' + mkFila('Santiago', 'txt-rojo', 'HCP cancha 32 · recibe 15', 6) + '</div>', 'mk-brillo'),
            mkTel('<div class="mk-alto">' + mkFila('Santiago', 'mk-negro', 'recibe 1 acá', 6, true) + '</div>', 'mk-brillo')];
  },
  stbl: function () {
    return [mkTel('<div class="mk-lb"><span class="txt-rojo">Team USA 655</span><span>terminado</span><span class="txt-azul">697 Team Europe</span></div>'),
      mkTel('<div class="mk-match azul"><small>STABLEFORD POR EQUIPO</small><b>Europe +42</b><small>se lleva los 3 puntos</small></div>')];
  },
  compartir: function () {
    return [mkTel('<p class="mk-chico">Captura → recortar → mandar. Sale con la barra del celular y medio menú.</p>'),
      mkTel('<div class="mk-premio"><small>RYDER MDQ · SÁBADO</small><b>USA 7 – 9 Europe</b><span>Miramar: Europe 2 – 1</span>' +
      '<span>Marayui: USA 2 – 0</span></div><div class="mk-wsp">Compartir por WhatsApp</div>')];
  },
  premios: function () {
    return [mkTel('<p class="mk-chico">Al terminar: planilla, calculadora y WhatsApp.</p>'),
      mkTel('<div class="mk-premio"><small>RYDER MDQ 2026</small><b>Team Europe 15½ – 12½</b>' +
      '<span>🏆 Mejor Stableford: Arizu · 38</span><span>🐦 Más birdies: Viboud · 5</span><span>⭐ MVP USA: Luqui · 3 pts</span></div>')];
  }
};
function demoHTML(k) {
  var d = DEMOS[k] && DEMOS[k]();
  if (!d) return '';
  return '<div class="mk-par"><div><span class="mk-tag antes">Hoy</span>' + d[0] + '</div>' +
    '<div><span class="mk-tag despues">Propuesta</span>' + d[1] + '</div></div>';
}

/* Los números del análisis: medidos el 20/11 contra el backend real, la planilla real y la
   app en un celular de 360 px (Playwright). Los toques salen del torneo simulado del testeo. */
var ANALISIS_DATOS = [
  { titulo: 'La planilla hoy', nota: 'Datos reales al 20/11, 18:50.', tiles: [
    ['1 / 12', 'con acceso', 'mal'], ['0 / 12', 'con foto', 'mal'], ['1', 'celular con avisos', 'mal'],
    ['0', 'líneas armadas', 'wa'], ['0', 'handicaps de cancha', 'wa'], ['79', 'versión del backend', 'ok']] },
  { titulo: 'Cuánto tarda la planilla', nota: 'Medido 6 veces cada uno desde afuera. El estado se guarda 15 s: pasado eso, la siguiente consulta paga la lectura completa.', barras: [
    ['Ping', 1.1, 5.1, '1,1 s', ''], ['Estado (recién leído)', 1.2, 5.1, '1,0 a 1,4 s', ''],
    ['Estado (vencido)', 4.3, 5.1, '3,5 a 5,1 s', 'mal']] },
  { titulo: 'Consultas durante una vuelta', nota: 'Cada celular abierto en Cargar, Ryder o Medal pregunta cada 12 segundos.', tiles: [
    ['300', 'por hora, un celular', ''], ['3.600', 'por hora, los 12', 'wa'], ['18.000', 'en 5 horas de juego', 'wa']] },
  { titulo: 'Toques para cargar los golpes', nota: 'Torneo simulado: 648 golpes cargados. Con + y − cada golpe arranca en el par.', barras: [
    ['Con + y − (hoy)', 1474, 1474, '1.474 toques · 2,3 por golpe', 'mal'], ['Con fila de números', 648, 1474, '648 toques · 1 por golpe (−56%)', 'ok']],
    tiles: [['17%', 'par', ''], ['43%', 'bogey', ''], ['30%', 'doble', 'wa'], ['10%', 'triple o birdie', '']] },
  { titulo: 'Tamaño de lo que se toca', nota: 'Apple y Google recomiendan al menos 44 a 48 px para un dedo. Cuenta botones y puntitos de hoyos.', barras: [
    ['Cargar', 50, 56, '50 de 56 por debajo de 44 px', 'mal'], ['Medal', 31, 44, '31 de 44', 'wa'],
    ['Jugadores', 37, 38, '37 de 38', 'mal'], ['Canchas', 80, 86, '80 de 86', 'mal']],
    tiles: [['40 px', 'botones + y −', 'wa'], ['55×38', 'cada pestaña', 'wa'], ['10 px', 'letra de pestañas', 'mal']] },
  { titulo: 'Letra chica y contraste', nota: 'Textos visibles con letra menor a 12 px, y contraste contra el blanco (lo recomendado es 4,5 a 1 o más).', barras: [
    ['Cargar', 42, 165, '42 de 165 textos', 'wa'], ['Medal', 39, 103, '39 de 103', 'mal'], ['Jugadores', 26, 79, '26 de 79', 'wa']],
    tiles: [['3,4 : 1', 'gris claro (rótulos)', 'mal'], ['7,5 : 1', 'gris oscuro', 'ok'], ['17,4 : 1', 'negro', 'ok']] },
  { titulo: 'Dónde queda lo importante', nota: 'Celular de 360×740. Porcentaje de la primera pantalla que hay que pasar antes de llegar a lo que se usa.', barras: [
    ['Cargar: primer jugador', 73, 100, 'al 73% de la pantalla', 'mal'], ['Medal: primer puesto', 66, 100, 'al 66%', 'wa']],
    tiles: [['4.475 px', 'alto de Canchas (6 pantallas)', 'wa'], ['3.028 px', 'alto de Ryder', '']] },
  { titulo: 'Peso de la primera carga', nota: 'Lo que baja el celular la primera vez (después queda guardado).', barras: [
    ['escudo.png', 204, 243, '204 KB', 'mal'], ['icono-512.png', 150, 243, '150 KB', 'wa'],
    ['app.js', 243, 243, '243 KB (68 KB comprimido)', ''], ['app.css', 52, 243, '52 KB (11 KB comprimido)', '']] }
];
var ANALISIS_CAPTURAS = [
  { img: 'analisis/cargar.jpg', titulo: 'Cargar, al entrar', marcas: [
    [86, 10, 'Pestañas en letra de 10 px: TARJETAS, JUGADORES y CANCHAS quedan pegadas.'],
    [4, 21, 'Cancha y línea: tres renglones de botones antes de ver el hoyo.'],
    [93, 51, 'El estado del match ocupa 13% de la pantalla.'],
    [5, 76, 'El primer jugador recién arranca al 73% de la pantalla.'],
    [25, 80, 'Rótulos en gris claro (3,4 : 1) y 10 a 11 px.']] },
  { img: 'analisis/cargar-abajo.jpg', titulo: 'Cargar, los cuatro jugadores', marcas: [
    [62, 51, 'Botones + y − de 40 px, pegados al número.'],
    [33, 65, '"un golpe" se repite en 3 de 4 jugadores.'],
    [92, 63, '"neto 4" en letra de máquina, chica.'],
    [80, 95, 'Con los cuatro cargados igual hay que tocar "Hoyo 2 →".']] },
  { img: 'analisis/ryder.jpg', titulo: 'Ryder, vista general', marcas: [
    [50, 23, 'Con 5 opciones, Catedral queda sola en otra fila.'],
    [8, 38, '"USA" aparece tres veces: escudo, nombre y color.'],
    [50, 56, 'Stableford por equipo: no dice quién se lleva los 3 puntos.']] },
  { img: 'analisis/medal.jpg', titulo: 'Medal', marcas: [
    [93, 30, 'El marcador de la Ryder se repite y empuja la tabla para abajo.'],
    [18, 55, 'Arranca en Medal neto: la gira se juega Stableford.'],
    [5, 69, 'El primer puesto aparece al 66% de la pantalla.']] }
];
function analisisDatosHTML() {
  return '<section class="card"><div class="sec-tit"><h2>Los números</h2><span class="eyebrow">medido el 20/11</span></div>' +
    ANALISIS_DATOS.map(function (d) {
      var h = '<div class="an-dato"><h4>' + esc(d.titulo) + '</h4>';
      if (d.barras) h += d.barras.map(function (b) {
        var w = Math.max(3, Math.round(b[1] / b[2] * 100));
        return '<div class="an-barra"><span>' + esc(b[0]) + '</span><div><i class="' + b[4] + '" style="width:' + w + '%"></i></div><b>' + esc(b[3]) + '</b></div>';
      }).join('');
      if (d.tiles) h += '<div class="an-tiles">' + d.tiles.map(function (t) {
        return '<div class="' + t[2] + '"><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span></div>';
      }).join('') + '</div>';
      return h + '<p class="an-nota">' + esc(d.nota) + '</p></div>';
    }).join('') + '</section>';
}
function analisisCapturasHTML() {
  return '<section class="card"><div class="sec-tit"><h2>Capturas reales</h2><span class="eyebrow">360 px</span></div>' +
    '<p class="an-intro">Así se ve hoy en un celular chico. Cada número marca algo para mejorar.</p>' +
    ANALISIS_CAPTURAS.map(function (c) {
      return '<div class="an-cap"><h4>' + esc(c.titulo) + '</h4><div class="an-cap-img"><img src="' + c.img + '" alt="' + esc(c.titulo) + '" loading="lazy">' +
        c.marcas.map(function (m, k) { return '<b style="left:' + m[0] + '%;top:' + m[1] + '%">' + (k + 1) + '</b>'; }).join('') + '</div>' +
        '<ol>' + c.marcas.map(function (m) { return '<li>' + esc(m[2]) + '</li>'; }).join('') + '</ol></div>';
    }).join('') + '</section>';
}
function vistaAnalisis() {
  var todos = [], n = 0;
  ANALISIS.forEach(function (g) { g.items.forEach(function (x) { todos.push(x); }); });
  var cuenta = function (f) { return todos.filter(f).length; };
  var h = '<div class="pila">' +
    '<div class="acc" style="padding:0"><button class="btn fin" data-acc="tab" data-v="perfil">← Volver al perfil</button></div>' +
    '<section class="card an-portada"><small>' + esc(ANALISIS_FECHA) + '</small><h2>Análisis de mejoras</h2>' +
    '<p>Lo que se puede mejorar de la app, de lo más urgente a lo que puede esperar. Primero los números medidos y las capturas ' +
    'reales; después cada mejora, con un ejemplo de cómo se ve hoy y cómo quedaría.</p>' +
    '<div class="an-kpi"><div><b>' + todos.length + '</b><span>mejoras</span></div>' +
    '<div class="urg"><b>' + ANALISIS[0].items.length + '</b><span>antes del 27</span></div>' +
    '<div><b>' + cuenta(function (x) { return x.demo; }) + '</b><span>con ejemplo</span></div>' +
    '<div class="ok"><b>' + cuenta(function (x) { return x.hecho; }) + '</b><span>hechas</span></div></div>' +
    '<div class="an-indice"><span>Los números</span><span>Capturas reales</span>' + ANALISIS.map(function (g, k) {
      return '<span class="' + (k === 0 ? 'urg' : '') + '">' + esc(g.grupo) + ' · ' + g.items.length + '</span>';
    }).join('') + '</div></section>';
  h += analisisDatosHTML() + analisisCapturasHTML();
  ANALISIS.forEach(function (g, gk) {
    h += '<section class="card' + (gk === 0 ? ' an-urgente' : '') + '"><div class="sec-tit"><h2>' + esc(g.grupo) + '</h2><span class="eyebrow">' + g.items.length + '</span></div>';
    g.items.forEach(function (x) {
      n++;
      h += '<div class="an-item' + (x.hecho ? ' hecho' : '') + '"><div class="an-cab"><b class="an-n">' + n + '</b><b class="an-t">' + esc(x.t) + '</b>' +
        '<span class="pin an-tam ' + (x.hecho ? 'h' : esc(x.tam)) + '">' + (x.hecho ? '✓ hecho' : esc(x.tam)) + '</span></div>' +
        '<p><i>Hoy:</i> ' + esc(x.hoy) + '</p><p><i>' + (x.hecho ? 'Listo:' : 'Propuesta:') + '</i> ' + esc(x.prop) + '</p>' +
        (x.demo ? demoHTML(x.demo) : '') + '</div>';
    });
    h += '</section>';
  });
  return h + nota('<div class="candado"><span>🛠️</span><span><b>Chico</b>: menos de una hora. <b>Mediano</b>: unas horas. ' +
    'Los ejemplos son maquetas para mirar: tocarlos no cambia nada. Decí cuáles querés y se hacen.</span></div>') + '</div>';
}

/* ============ armado ============ */
var TABS = [['cargar', 'Cargar'], ['ryder', 'Ryder'], ['posiciones', 'Medal'], ['tarjetas', 'Tarjetas'], ['jugadores', 'Jugadores'], ['canchas', 'Canchas']];

function desplegableJugadores() {
  if (!TEST || !UI.selector) return '';
  var y = yo();
  return '<div class="drop-fondo" data-acc="cerrar-selector"></div>' +
    '<div class="drop"><div class="tit">Entrar como</div>' +
    E.jugadores.map(function (j) {
      var soy = String(j.matricula) === String(UI.yoTest);
      return '<button data-acc="test-yo" data-v="' + j.matricula + '" aria-current="' + soy + '">' +
        avatar(j) + '<span><span class="' + claseTxt(j).trim() + '">' + esc(j.nombre) + '</span>' +
        '<i>HCP ' + j.handicap + ' · ' + esc(nombreEquipo(j.equipo)) +
        (j.rol === 'admin' ? ' · organizador' : '') + '</i></span>' +
        (soy ? '<span class="tick">✓</span>' : '') + '</button>';
    }).join('') +
    '<button data-acc="ver-perfil"><span class="av">👤</span><span>Ver el perfil de ' +
    esc(nombreCorto(y ? y.nombre : '')) + '<i>editar nombre, handicap, equipo y foto</i></span></button></div>';
}

function barraEstado() {
  if (TEST) return '<div class="barra-estado test">🧪 Testeo · ' +
    (TSYNC === 'local' ? 'solo en este dispositivo: falta actualizar el código de la planilla'
     : !navigator.onLine ? 'sin señal, ' + (TPEND.length ? TPEND.length + ' cambio(s) esperando' : 'se sincroniza al volver')
     : TPEND.length ? 'subiendo ' + TPEND.length + ' cambio(s)…'
     : TSYNC === 'error' ? 'no se pudo sincronizar, reintenta solo'
     : 'compartido: todos los dispositivos ven lo mismo') +
    ' · <button class="btn fin" data-acc="test-salir">salir</button></div>';
  if (COLA.length && !navigator.onLine)
    return '<div class="barra-estado">📴 Sin señal · ' + COLA.length + ' golpe' + (COLA.length > 1 ? 's' : '') + ' esperando para subir</div>';
  if (sincronizando) return '<div class="barra-estado sync"><i class="girar"></i>Sincronizando…</div>';
  if (descartados) return '<div class="barra-estado">⚠️ ' + descartados + ' golpe' + (descartados > 1 ? 's' : '') +
    ' no se pudo subir: ' + esc(textoError(motivoDescarte || 'fallo')) + ' Revisá esa tarjeta. ' +
    '<button class="btn fin" data-acc="sync-ok">entendido</button></div>';
  if (COLA.length) return '<div class="barra-estado">⏳ ' + COLA.length + ' cambio' + (COLA.length > 1 ? 's' : '') + ' sin subir' +
    (ultimoError && ultimoError !== 'sin_conexion' ? ' (' + esc(motivoCorto({ error: ultimoError })).replace(/\.$/, '') + ')' : '') +
    ' · <button class="btn fin" data-acc="sync">reintentar</button></div>';
  if (!navigator.onLine) return '<div class="barra-estado">📴 Sin señal · todo lo que cargues se guarda igual</div>';
  return '';
}
/* Las explicaciones no van intercaladas con lo que se toca: se juntan acá y
   salen todas juntas al pie de la pantalla. Los avisos de problema (.aviso) sí
   quedan donde está el problema. */
var NOTAS = [];
function nota(html) { if (NOTAS.indexOf(html) < 0) NOTAS.push(html); return ''; }
function notasHTML() {
  if (!NOTAS.length) return '';
  var h = '<section class="notas"><h3>Cómo funciona</h3>' + NOTAS.join('') + '</section>';
  NOTAS = [];
  return h;
}

/* Andres (27/11): la Ryder es el modo oficial. Los botones de Partida, Testeo e
   Info del viaje quedan ocultos (no se borran): poner true para que vuelvan a aparecer. */
var MODOS_EXTRA = false;
/* Andres (4/12): vuelve el botón ⚡ Partida (partida rápida) arriba; Testeo e Info del viaje siguen ocultos. */
var MODO_PARTIDA = true;

function pintar() {
  NOTAS = [];
  if (!MODOS_EXTRA && !TEST && (UI.tab === 'testeo' || (!MODO_PARTIDA && (UI.tab === 'rapida' || UI.tab === 'rapidaRyder')))) UI.tab = 'cargar';
  var ft = document.getElementById('fv-test');   // botón flotante: muestra si estás en testeo
  var fvv = document.getElementById('flot-viaje');   // Info del viaje también oculto (Andres, 27/11)
  if (fvv) { fvv.hidden = !MODOS_EXTRA && !TEST; var fb = fvv.querySelector('.fv-btn'); if (fb) fb.hidden = !MODOS_EXTRA; }
  if (ft) { ft.hidden = !MODOS_EXTRA && !TEST; ft.classList.toggle('on', !!TEST); ft.querySelector('b').textContent = TEST ? 'Salir del testeo' : 'Testeo'; }
  var fe = document.getElementById('fv-esc');
  if (fe) {
    fe.hidden = !TEST;
    fe.innerHTML = TEST ? ESCENARIOS.map(function (x) {
      return '<button type="button" data-acc="escenario" data-v="' + x[0] + '" aria-pressed="' + ((E && E.escenario) === x[0]) + '">' + x[1] + '</button>';
    }).join('') : '';
  }
  var app = document.getElementById('app');
  if (!SES && !TEST) { app.innerHTML = vistaIngreso() + notasHTML(); return; }
  if (!E) { app.innerHTML = '<div class="pantalla"><p class="vacio">Cargando el torneo…</p></div>'; return; }
  var y = yo();
  var vista = UI.tab === 'cargar' ? vistaCargar() : UI.tab === 'tarjetas' ? vistaTarjetas() :
    UI.tab === 'jugadores' ? vistaJugadores() : UI.tab === 'canchas' ? vistaCanchas() :
    UI.tab === 'ryder' ? vistaRyder() : UI.tab === 'perfil' ? vistaPerfil() : UI.tab === 'jugador' ? vistaJugador() :
    UI.tab === 'testeo' ? vistaTesteo() : UI.tab === 'analisis' ? vistaAnalisis() : UI.tab === 'rapida' ? vistaRapida(false) :
    UI.tab === 'rapidaRyder' ? vistaRapida(true) : vistaPosiciones();
  app.innerHTML = barraEstado() + '<div class="topbar"><div class="topbar-in">' +
    '<div class="cab-top">' +
    '<h1 class="logo">' + MARCA + '</h1>' +
    '<div class="cab-der">' +
    '<button class="chip-estado" data-acc="info"><span class="punto' + (navigator.onLine ? ' vivo' : ' gris') + '"></span>' +
    (navigator.onLine ? 'Vivo' : 'Sin señal') + '</button>' +
    (MODOS_EXTRA || TEST ? '<button class="chip-test' + (TEST ? ' on' : '') + '" ' +
    (TEST ? 'data-acc="tab" data-v="testeo"' : 'data-acc="test-entrar"') + '>🧪 Testeo</button>' : '') +
    (MODOS_EXTRA || MODO_PARTIDA ? '<button class="chip-test' + (UI.tab === 'rapida' || UI.tab === 'rapidaRyder' ? ' on' : '') + '" data-acc="rapida">⚡ Partida</button>' : '') +
    '<button class="chip-test' + (!TEST && ['rapida', 'rapidaRyder', 'testeo'].indexOf(UI.tab) < 0 ? ' on' : '') + '" data-acc="copa">🏆 Ryder</button>' +
    '<button class="btn-perfil" data-acc="ir-perfil">' + avatar(y) +
    '<span class="nom">' + esc(nombreCorto(y ? y.nombre : '')) + '</span></button></div></div>' +
    '<nav class="tabs">' + TABS.map(function (t) {
      return '<button data-acc="tab" data-v="' + t[0] + '" aria-current="' + (UI.tab === t[0]) + '">' + t[1] + '</button>';
    }).join('') + '</nav></div></div>' +
    desplegableJugadores() +
    '<div class="wrap"><main>' + (UI.tab === 'perfil' ? '' : bannerAvisos()) + vista + notasHTML() + '</main>' +
    '<footer class="pie">Ryder MDQ · ' + esc(E.torneo.edicion || '') + ' · ' + VERSION +
    (E.sello ? '<small>actualizado ' + hora(E.sello) + '</small>' : '') + '</footer></div>';
}

/* ============ acciones ============ */
document.addEventListener('click', function (ev) {
  var b = ev.target.closest('[data-acc]');
  if (!b || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
  var a = b.getAttribute('data-acc'), v = b.getAttribute('data-v');

  if (a === 'perfil-alta') { UI.perfilAlta = v || null; guardarUI(); pintar(); return; }
  if (a === 'modo') { UI.ingreso = v; ultimoError = ''; UI.olvideMat = null; UI.olvideOk = null; guardarUI(); pintar(); return; }
  if (a === 'olvide-pedir') { olvidePedir(); return; }
  if (a === 'olvide-aplicar') { olvideAplicar(); return; }
  if (a === 'olvide-otro') { UI.olvideMat = null; UI.olvideOk = null; ultimoError = ''; guardarUI(); pintar(); return; }
  if (a === 'ver-pedidos') { verPedidos(b); return; }
  if (a === 'entrar' || a === 'registrar') { ingresar(a === 'registrar'); return; }
  if (a === 'salir') { if (confirm('¿Cerrar sesión en este celular?')) salir(); return; }
  if (a === 'quitar-foto') { accionar({ accion: 'foto', quitar: true }); return; }
  if (a === 'test-entrar') { entrarTest(false); return; }
  if (a === 'escenario') { escenarioTest(v); return; }
  if (a === 'test-toggle') { if (TEST) salirTest(); else entrarTest(false); window.scrollTo(0, 0); return; }
  if (a === 'reiniciar') { reiniciar(v); return; }
  if (a === 'test-salir') { salirTest(); return; }
  if (a === 'test-regenerar') { if (confirm('Se sortean de nuevo handicaps, tarjetas y partidos, y se borra lo anotado en el testeo de TODOS los dispositivos. ¿Seguimos?')) entrarTest(true); return; }
  if (a === 'test-yo') { UI.yoTest = v; UI.hoyo = 0; UI.selector = false; guardarUI(); pintar(); return; }
  if (a === 'rapida') { UI.tab = 'rapida'; guardarUI(); pintar(); return; }
  if (a === 'copa') { if (TEST) salirTest(); UI.tab = 'cargar'; UI.canchaRyder = 'general'; guardarUI(); pintar(); window.scrollTo(0, 0); return; }
  if (a === 'rapida-ryder') { UI.tab = 'rapidaRyder'; guardarUI(); pintar(); return; }
  if (a && a.indexOf('pr-') === 0) { accionRapida(a, v, b); return; }
  if (a === 'sync') { sincronizar(); return; }
  if (a === 'sync-ok') { descartados = 0; motivoDescarte = ''; pintar(); return; }
  if (a === 'probar') { probarConexion(b); return; }
  if (a === 'avisos-activar') { activarAvisos(); return; }
  if (a === 'avisos-apagar') { desactivarAvisos(); return; }
  if (a === 'avisos-probar') { probarAvisos(); return; }
  if (a === 'avisos-no') { UI.avisosNo = true; guardarUI(); refrescarAvisos(); return; }
  if (a === 'instalar') {
    if (!promptInstalar) return;
    promptInstalar.prompt();
    promptInstalar.userChoice.then(function () { promptInstalar = null; refrescarInstalar(); },
                                   function () { promptInstalar = null; refrescarInstalar(); });
    return;
  }
  if (a === 'info') { alert(textoInfo()); return; }
  if (!E) return;

  if (a === 'tab') {
    UI.tab = v; UI.editando = null;
    if ((v === 'cargar' || v === 'ryder') && SES && !TEST) traerEstado().then(pintar, function () {});
  }
  else if (a === 'ver-jug') {
    if (ev.target.closest('label, button, input')) return;
    var yoA = yo();
    if (yoA && String(yoA.matricula) === String(v) && !TEST) UI.tab = 'perfil';
    else { UI.verJug = v; UI.tab = 'jugador'; }
    window.scrollTo(0, 0);
  }
  else if (a === 'ir-perfil') {
    if (TEST) { UI.selector = !UI.selector; guardarUI(); pintar(); return; }
    UI.tab = 'perfil';
  }
  else if (a === 'cerrar-selector') { UI.selector = false; guardarUI(); pintar(); return; }
  else if (a === 'ver-perfil') { UI.selector = false; UI.tab = 'perfil'; }
  else if (a === 'lb-cancha') { UI.canchaLb = v; }
  else if (a === 'ryder-cancha') { UI.canchaRyder = v; }
  else if (a === 'armar') { armarPartidos(v); return; }
  else if (a === 'armar-lineas') { UI.armando = v || null; }
  else if (a === 'cargar-lineas-gira') {
    var lgC = lineasGira(v), cG = cancha(v);
    if (!lgC || !cG || partidosDe(v).length) return;
    var matsG = function (js) { return js.map(function (j) { return String(j.matricula); }); };
    accionar({ accion: 'partidos', cancha: v, formato: cG.formato || FORMATO_GIRA[v] || '',
      lista: lgC.map(function (l) { return { usa: matsG(l.usa), eur: matsG(l.eur) }; }) });
    return;
  }
  else if (a === 'pasar-equipo') { accionar({ accion: 'equipoJugador', matricula: v, equipo: b.getAttribute('data-i') }); return; }
  else if (a === 'precargar') {
    if (!confirm('Se cargan los 12 de la gira con el handicap y el equipo de la planilla. Los que ya están se actualizan. ¿Seguimos?')) return;
    accionar({ accion: 'precargar' }).then(function (res) {
      if (res && res.ok && res.resumen) alert('Listo: ' + res.resumen.nuevos + ' perfiles nuevos y ' + res.resumen.actualizados + ' actualizados.');
    }, function () {});
    return;
  }
  else if (a === 'metrica') { UI.metrica = v; }
  else if (a === 'sel-cancha') { UI.cancha = v; UI.hoyo = primerLibre(); }
  else if (a === 'vista-tc') { UI.vistaTc = v; }
  else if (a === 'tc-ver') { UI.tcVer = Number(v) === 2 ? 2 : 1; }
  else if (a === 'ver-jug') { UI.canchaLb = UI.canchaLb; }
  else if (a === 'ir-hoyo') { UI.hoyo = Number(v); }
  else if (a === 'hoyo-prev') { UI.hoyo = Math.max(0, UI.hoyo - 1); }
  else if (a === 'hoyo-next') {
    var cAct = canchaActual(), ult = ((UI.modoCarga !== 'mia' || (cAct && cAct.formato === 'scramble')) ? hoyosCancha(cAct) : 18) - 1;
    if (UI.hoyo >= ult) {
      if (cAct && cAct.formato === 'scramble') { UI.tab = 'ryder'; UI.canchaRyder = cAct.id; }
      else { UI.tab = 'posiciones'; UI.canchaLb = cAct.id; }
    } else UI.hoyo++;
  }
  else if (a === 'mas' || a === 'menos' || a === 'set' || a === 'borrar') { anotarGolpe(a, v); return; }
  else if (a === 'sc-mas' || a === 'sc-menos' || a === 'sc-set' || a === 'sc-borrar' || a === 'sc-salida') { anotarScramble(a.slice(3), v); return; }
  else if (a === 'ln-mas' || a === 'ln-menos' || a === 'ln-lev') { anotarLinea(a === 'ln-mas' ? 'mas' : (a === 'ln-lev' ? 'lev' : 'menos'), v); return; }
  else if (a === 'modo-carga') { UI.modoCarga = v; }
  else if (a === 'sel-linea' || a === 'ir-linea') {
    UI.lineas = UI.lineas || {};
    UI.lineas[v] = Number(b.getAttribute('data-i'));
    UI.modoCarga = 'linea';
    if (a === 'ir-linea') { UI.cancha = v; UI.tab = 'cargar'; }
    UI.hoyo = primerLibre();
    if (!TEST && SES) traerEstado().then(pintar, function () {});
  }
  else if (a === 'abrir-cancha') { UI.editando = (UI.editando === v ? null : v); }
  else if (a === 'preset') {
    var lista = TARJETAS_OFICIALES[v], t = lista && lista[Number(b.getAttribute('data-i'))];
    if (!t) return;
    if (!confirm('¿Cargar la tarjeta ' + t.etiqueta + '? Reemplaza el par y el índice de los 18 hoyos.')) return;
    accionar({ accion: 'cancha', id: v, nombre: t.nombre, par: t.par.slice(), si: t.si.slice(), confirmada: true });
    return;
  }
  else if (a === 'confirmar') { var c = cancha(v); accionar({ accion: 'cancha', id: v, confirmada: !c.confirmada }); return; }
  else if (a === 'formato') {
    var nuevo = b.getAttribute('data-i'), cc = cancha(v);
    if (!cc || (cc.formato || '') === nuevo) return;
    var hay = partidosDe(v).length;
    if (hay && !confirm('Cambiar la modalidad borra los ' + hay + ' partido(s) ya armados de este día. ¿Seguimos?')) return;
    accionar({ accion: 'cancha', id: v, formato: nuevo }).then(function () {
      if (hay) return accionar({ accion: 'partidos', cancha: v, formato: nuevo, lista: [] });
    });
    return;
  }
  else if (a === 'mi-equipo') { accionar({ accion: 'perfil', equipo: v }); return; }
  else if (a === 'reset') { if (confirm('Esto borra TODAS las tarjetas de las 3 canchas. ¿Seguro?')) accionar({ accion: 'borrar' }); return; }
  else if (a === 'exportar') { exportar(); return; }
  else return;
  guardarUI(); pintar();
});

document.addEventListener('change', function (ev) {
  var el = ev.target.closest('[data-acc]');
  if (!el) return;
  var acc = el.getAttribute('data-acc');
  if (acc === 'pr-nombre' || acc === 'pr-hcp') {
    cambioRapida(acc, Number(el.getAttribute('data-v')), el.value);
    return;
  }
  if (!E) return;
  var a = acc, v = el.getAttribute('data-v'), i = Number(el.getAttribute('data-i'));
  if (a === 'ed-foto') { if (el.files && el.files[0]) subirFoto(el.files[0], el.getAttribute('data-mat')); el.value = ''; return; }
  else if (a === 'ed-perfil') {
    var p = { accion: 'perfil' };
    if (v === 'handicap') {
      var nh = numeroHcp(el.value);
      if (nh === null) { pintar(); return; }
      p.handicap = Math.max(0, Math.min(54, nh));
    } else p[v] = el.value.trim();
    accionar(p);
  }
  else if (a === 'ed-pass') {
    if (!el.value) return;
    if (!esPin(el.value)) { alert('El PIN son ' + PIN_LARGO + ' números.'); return; }
    accionar({ accion: 'perfil', password: el.value }).then(function () { el.value = ''; alert('PIN cambiado.'); });
  }
  else if (a === 'ed-cancha') { accionar({ accion: 'cancha', id: v, nombre: el.value.trim() }); }
  else if (a === 'ed-par' || a === 'ed-si') {
    var c = cancha(v); if (!c) return;
    var par = c.par.slice(), si = c.si.slice();
    if (a === 'ed-par') par[i] = Math.min(6, Math.max(3, Number(el.value) || 4));
    else si[i] = Math.min(18, Math.max(1, Number(el.value) || 1));
    accionar({ accion: 'cancha', id: v, par: par, si: si });
  }
  else if (a === 'ed-capitan') { var cq = { accion: 'capitanes' }; cq[v] = el.value; accionar(cq); }
  else if (a === 'ed-linea') {
    var nL = el.getAttribute('data-i'), ladoL = el.getAttribute('data-lado');
    var sels = Array.prototype.slice.call(document.querySelectorAll('select[data-acc="ed-linea"][data-v="' + v + '"][data-i="' + nL + '"][data-lado="' + ladoL + '"]'));
    var mats = [];
    sels.forEach(function (x) { if (x.value && mats.indexOf(x.value) < 0) mats.push(x.value); });
    accionar({ accion: 'linea', cancha: v, lado: ladoL, n: Number(nL), mats: mats });
  }
  else if (a === 'ed-hcp-cancha') { accionar({ accion: 'hcpCancha', cancha: v, lista: [{ matricula: el.getAttribute('data-i'), hcp: el.value.trim() }] }); }
  else if (a === 'ed-hcp-eq') { accionar({ accion: 'hcpEquipo', partido: v, lado: el.getAttribute('data-i'), hcp: el.value.trim() }); }
  else if (a === 'ed-eq') { var q = { accion: 'equipos' }; q[v] = el.value.trim(); accionar(q); }
  else if (a === 'ed-torneo') { var t = { accion: 'torneo' }; t[v] = el.value.trim(); accionar(t); }
});

function ingresar(alta) {
  var mat = (document.getElementById('i-mat') || {}).value || '';
  var pass = ((document.getElementById('i-pass') || {}).value || '').trim();
  if (!mat.trim()) { ultimoError = 'falta_matricula'; pintar(); return; }
  if (!pass) { ultimoError = 'falta_clave'; pintar(); return; }
  UI.matIngreso = mat.trim(); UI.claveIngreso = pass;
  var cuerpo = { accion: alta ? 'registrar' : 'login', matricula: mat.trim(), password: pass };
  if (alta && UI.perfilAlta) {
    cuerpo.perfil = UI.perfilAlta;
    cuerpo.handicap = numeroHcp((document.getElementById('i-hcp') || {}).value) || '';
  } else if (alta) {
    cuerpo.nombre = (document.getElementById('i-nom') || {}).value || '';
    cuerpo.handicap = numeroHcp((document.getElementById('i-hcp') || {}).value) || 0;
  }
  ultimoError = '';
  pedir(cuerpo).then(function (res) {
    if (res && res.ok) {
      SES = { token: res.token, matricula: res.jugador.matricula };
      UI.perfilAlta = null; PERFILES_LIBRES = null; UI.ingreso = 'entrar'; UI.matIngreso = ''; UI.claveIngreso = '';
      guardarLS(LS.ses, SES);
      adoptar(res.estado);
      UI.tab = 'cargar';
      guardarUI(); pintar(); arrancarReloj();
    } else if (res && res.error === 'no_registrado' && !alta) {
      UI.ingreso = 'alta'; UI.perfilAlta = null; ultimoError = ''; pintar();   // primera vez: elegir quién es
    } else { ultimoError = (res && res.error) || 'fallo'; pintar(); }
  }, function (err) { ultimoError = (err && err.message) || 'sin_conexion'; pintar(); });
}

function duplas(eq) {
  var r = [], a = 0, b = eq.length - 1;
  while (a < b) { r.push([String(eq[a].matricula), String(eq[b].matricula)]); a++; b--; }   // el mejor con el último
  if (a === b) r.push([String(eq[a].matricula)]);
  return r;
}
// Tríos parejos: se reparte en serpentina por handicap (1-4-5 / 2-3-6 con seis jugadores).
function trios(eq) {
  var n = Math.max(1, Math.round(eq.length / 3)), g = [], i;
  for (i = 0; i < n; i++) g.push([]);
  eq.forEach(function (j, k) { var vuelta = Math.floor(k / n), pos = k % n; g[vuelta % 2 ? n - 1 - pos : pos].push(String(j.matricula)); });
  return g;
}
function armarPartidos(cid) {
  var c = cancha(cid);
  if (!c || !c.formato) { alert('Primero elegí el formato de la jornada en la pestaña Canchas.'); return; }
  var porHcp = function (a, b) { return (Number(a.handicap) || 99) - (Number(b.handicap) || 99); };
  var usa = E.jugadores.filter(function (j) { return j.equipo === 'rojo'; }).sort(porHcp);
  var eur = E.jugadores.filter(function (j) { return j.equipo === 'azul'; }).sort(porHcp);
  if (!usa.length || !eur.length) { alert('Faltan jugadores en alguno de los dos equipos.'); return; }

  var lista = [], i, n;
  if (c.formato === 'singles') {
    n = Math.min(usa.length, eur.length);
    for (i = 0; i < n; i++) lista.push({ usa: [String(usa[i].matricula)], eur: [String(eur[i].matricula)] });
  } else {
    var pu = c.formato === 'scramble' ? trios(usa) : duplas(usa), pe = c.formato === 'scramble' ? trios(eur) : duplas(eur);
    n = Math.min(pu.length, pe.length);
    for (i = 0; i < n; i++) lista.push({ usa: pu[i], eur: pe[i] });
  }
  if (!confirm('Se van a armar ' + lista.length + ' partido(s) de ' + FORMATOS[c.formato] +
    ' emparejando por handicap. Si ya había partidos en este día, se reemplazan. ¿Seguimos?')) return;
  accionar({ accion: 'partidos', cancha: cid, formato: c.formato, lista: lista });
}

function olvidePedir() {
  var mat = ((document.getElementById('o-mat') || {}).value || '').trim();
  if (!mat) { ultimoError = 'falta_matricula'; pintar(); return; }
  ultimoError = '';
  pedir({ accion: 'resetPedir', matricula: mat }).then(function (res) {
    if (res && res.ok) {
      UI.olvideMat = mat; UI.olvideOk = res.organizador || 'el organizador';
    } else ultimoError = (res && res.error) || 'fallo';
    guardarUI(); pintar();
  }, function (err) { ultimoError = (err && err.message) || 'sin_conexion'; pintar(); });
}
function olvideAplicar() {
  var cod = ((document.getElementById('o-cod') || {}).value || '').trim();
  var pass = (document.getElementById('o-pass') || {}).value || '';
  ultimoError = '';
  pedir({ accion: 'resetAplicar', matricula: UI.olvideMat, codigo: cod, password: pass }).then(function (res) {
    if (res && res.ok) {
      SES = { token: res.token, matricula: res.jugador.matricula };
      UI.perfilAlta = null; PERFILES_LIBRES = null;
      guardarLS(LS.ses, SES);
      adoptar(res.estado);
      UI.ingreso = 'entrar'; UI.olvideMat = null; UI.olvideOk = null; UI.tab = 'posiciones';
      guardarUI(); pintar(); arrancarReloj();
    } else { ultimoError = (res && res.error) || 'fallo'; pintar(); }
  }, function (err) { ultimoError = (err && err.message) || 'sin_conexion'; pintar(); });
}
function verPedidos(boton) {
  boton.textContent = 'Buscando…';
  pedir({ accion: 'resetPendientes', token: SES && SES.token }).then(function (res) {
    PEDIDOS = (res && res.ok) ? res.pedidos : [];
    pintar();
  }, function () { PEDIDOS = []; pintar(); });
}

/* Un nombre o un handicap que cambia se propaga solo: todo se recalcula a
   partir de PR.jugadores, así que basta con guardar y repintar. */
function cambioRapida(a, i, valor) {
  if (!PR || !PR.jugadores[i]) return;
  if (a === 'pr-nombre') {
    PR.jugadores[i].nombre = String(valor).trim() || ('Jugador ' + (i + 1));
  } else {
    var n = numeroHcp(valor);
    if (n === null) { pintar(); return; }     // no se entiende: se deja el que estaba
    PR.jugadores[i].hcp = Math.max(0, Math.min(54, n));
  }
  guardarPR(); pintar();
  if (PR.id) prGuardarRemoto(false);        // que la planilla quede con el dato nuevo
}

function accionRapida(a, v, b) {
  if (!PR) PR = prNueva();
  var i = Number(v);
  if (a === 'pr-agregar') {
    if (PR.jugadores.length >= 4) return;
    PR.jugadores.push({ nombre: 'Jugador ' + (PR.jugadores.length + 1), hcp: 18, hoyos: nulos() });
  }
  else if (a === 'pr-quitar') {
    if (PR.jugadores.length <= 2) return;
    PR.jugadores.splice(i, 1);
    if (PR.anoto != null && PR.anoto >= PR.jugadores.length) PR.anoto = null;
  }
  else if (a === 'pr-destacar') {
    if (!PR.destacados) PR.destacados = [];
    var d = PR.destacados.indexOf(v);
    if (d >= 0) PR.destacados.splice(d, 1); else PR.destacados.push(v);
  }
  else if (a === 'pr-ver-todos') PR.verTodos = !PR.verTodos;
  else if (a === 'pr-vista') PR.vista = v;
  else if (a === 'pr-tc') PR.vistaTc = v;
  else if (a === 'pr-pct') PR.pct = Number(v) || ALLOWANCE;
  else if (a === 'pr-anoto') PR.anoto = (v === '' ? null : Number(v));
  else if (a === 'pr-cancha') PR.cancha = v;
  else if (a === 'pr-segunda') PR.segunda = v === '1';
  else if (a === 'pr-pareja') PR.pareja = i;
  else if (a === 'pr-empezar') { prEmpezar(); return; }
  else if (a === 'pr-prev') PR.hoyo = Math.max(0, PR.hoyo - 1);
  else if (a === 'pr-next') PR.hoyo = Math.min(17, PR.hoyo + 1);
  else if (a === 'pr-ir') PR.hoyo = i;
  else if (a === 'pr-mas' || a === 'pr-menos') {
    var c = canchaPR(PR.cancha), par = Number(c.par[PR.hoyo]) || 4;
    var act = PR.jugadores[i].hoyos[PR.hoyo];
    PR.jugadores[i].hoyos[PR.hoyo] = (a === 'pr-mas')
      ? (act == null ? par : act + 1)
      : (act == null ? par : Math.max(1, act - 1));
  }
  else if (a === 'pr-subir') { prSubirAhora(b); return; }
  else if (a === 'pr-guardar') { prGuardarRemoto(true); return; }
  else if (a === 'pr-cerrar') {
    if (!confirm('¿Terminar la partida? Se guarda en la planilla y volvés al armado.')) return;
    prGuardarRemoto(false).then(function () { PR = PR.ryder ? prNuevaRyder() : prNueva(); guardarPR(); pintar(); }, function () {});
    return;
  }
  else if (a === 'pr-historial') { prCargarHistorial(b); return; }
  else return;
  guardarPR(); pintar();
}

/* Lo que hay que mandarle a la planilla para abrir la partida. */
function prAlta() {
  return { accion: 'prCrear', token: SES && SES.token, cancha: canchaPR(PR.cancha).nombre,
    modalidad: prEtiquetaModalidad(),
    jugadores: PR.jugadores.map(function (j) {
      return { nombre: j.nombre, hcp: j.hcp, equipo: '' };
    }) };
}
function prArrancarLocal(motivo) {
  PR.id = 'local-' + Date.now();
  PR.motivoLocal = motivo || '';
  guardarPR(); pintar();
}

/* La vuelta arranca SIEMPRE. Si la planilla no la puede abrir, se juega en el
   celular y se sube después: una partida rápida no se pierde porque el backend
   conteste mal. Antes, un error del servidor te dejaba parado en el armado. */
function prEmpezar() {
  if (TEST || !SES) { prArrancarLocal(TEST ? '' : 'Entrá con tu matrícula para que quede en la planilla.'); return; }
  pedir(prAlta()).then(function (res) {
    if (res && res.ok) { PR.id = res.id; PR.motivoLocal = ''; guardarPR(); pintar(); }
    else prArrancarLocal(motivoCorto(res));
  }, function () { prArrancarLocal('Sin conexión con la planilla.'); });
}

/* Segundo intento, a pedido: abre la partida en la planilla y le sube lo jugado. */
function prSubirAhora(boton) {
  if (!SES || TEST) return;
  boton.textContent = 'Subiendo…'; boton.disabled = true;
  pedir(prAlta()).then(function (res) {
    if (res && res.ok) {
      PR.id = res.id; PR.motivoLocal = ''; guardarPR();
      prGuardarRemoto(true);
    } else { PR.motivoLocal = motivoCorto(res); guardarPR(); pintar(); }
  }, function () { PR.motivoLocal = 'Sin conexión con la planilla.'; guardarPR(); pintar(); });
}

// Cómo se rotula la partida en la planilla: ya no hay una sola modalidad
function prEtiquetaModalidad() {
  if (PR.ryder) return 'Ryder rápida · four-ball, foursome, scramble e individual';
  var n = PR.jugadores.length, s = prTrios(n).length;
  return 'Todas · ' + prParejas(n).length + ' match' + (s ? ' + ' + s + ' sindicato' : '') +
    (PR.segunda === false ? '' : ' · 2ª bola desempata');
}

function prGuardarRemoto(avisar) {
  var r = prTodo();
  if (!PR.id || PR.id.indexOf('local-') === 0 || !SES || TEST) {
    if (avisar) alert('Esta partida está sólo en el celular. Para mandarla a la planilla usá ' +
      '"Subirla a la planilla", arriba.');
    return Promise.resolve();
  }
  return pedir({ accion: 'prGuardar', token: SES.token, id: PR.id, resultado: PR.ryder ? ryTextoGuardado(prRyder()) : prTextoGuardado(r),
    jugadores: PR.jugadores.map(function (j, k) {
      return { nombre: j.nombre, hcp: j.hcp, equipo: '',
        hoyos: j.hoyos, bruto: r.bruto[k], neto: r.neto[k],
        resultado: r.sindicatos.filter(function (s) { return s.trio.indexOf(k) >= 0; })
          .map(function (s) { return s.puntos[s.trio.indexOf(k)] + ' pts'; }).join(' / ') };
    }) }).then(function (res) {
    if (res && res.ok) {
      PR.guardado = new Date().toTimeString().slice(0, 5);
      guardarPR(); pintar();
      if (avisar) alert('Guardada en la planilla.');
    } else if (avisar) alert(mensajeError(res));
  }, function () { if (avisar) alert('Sin conexión: quedó guardada en el celular.'); });
}

function prCargarHistorial(boton) {
  if (!SES || TEST) { PARTIDAS = []; pintar(); return; }
  boton.textContent = 'Buscando…';
  pedir({ accion: 'prLista', token: SES.token }).then(function (res) {
    PARTIDAS = (res && res.ok) ? res.partidas : [];
    pintar();
  }, function () { PARTIDAS = []; pintar(); });
}

function primerLibre() {
  var c = canchaActual(), y = yo();
  if (!c || !y) return 0;
  if (c.formato === 'scramble') {
    var sl = lineaSel(c.id).l, ts = sl ? tarjetaEquipo(sl.ms[0].id, sl.lado) : [], ns = hoyosCancha(c);
    for (var q = 0; q < ns; q++) if (ts[q] == null) return q;
    return ns - 1;
  }
  var fs = esFoursomes(c, y);
  var t = fs ? tarjetaEquipo(fs.m.id, fs.lado) : hoyosDe(c.id, y.matricula), n = fs ? hoyosCancha(c) : 18;
  for (var i = 0; i < n; i++) if (t[i] == null) return i;
  return n - 1;
}

/* Un golpe cargado por el que anota la línea (cualquiera, cualquier línea). El
   destino dice de quién es la tarjeta: 'jug:<matrícula>' o, en foursomes,
   'lado:<partido>|usa' / 'lado:<partido>|eur'. */
function anotarLinea(a, destino) {
  var c = canchaActual(), y = yo();
  if (!c || !y) return;
  var esLado = destino.indexOf('lado:') === 0;
  var clave = destino.slice(destino.indexOf(':') + 1), m = null;
  if (esLado) {
    var pid = clave.slice(0, clave.lastIndexOf('|'));
    clave = clave.slice(clave.lastIndexOf('|') + 1);
    m = partidosDe(c.id).filter(function (x) { return x.id === pid; })[0];
    if (!m || (clave !== 'usa' && clave !== 'eur')) return;
  } else if (!puedeEditar(clave, c.id)) return;

  var arr = esLado ? tarjetaEquipo(m.id, clave) : hoyosDe(c.id, clave);
  var par = Number(c.par[UI.hoyo]) || 4, act = arr[UI.hoyo];
  var nuevo = (a === 'lev') ? LEVANTO : (a === 'mas') ? (act == null ? par : act + 1)
                            : (act == null ? par : Math.max(1, act - 1));

  var t = null, i;
  if (esLado) {
    E.tarjetasEquipo = E.tarjetasEquipo || [];
    for (i = 0; i < E.tarjetasEquipo.length; i++)
      if (E.tarjetasEquipo[i].partido === m.id && E.tarjetasEquipo[i].lado === clave) { t = E.tarjetasEquipo[i]; break; }
    if (!t) { t = { partido: m.id, lado: clave, hoyos: new Array(18).fill(null) }; E.tarjetasEquipo.push(t); }
  } else {
    for (i = 0; i < E.tarjetas.length; i++)
      if (E.tarjetas[i].cancha === c.id && String(E.tarjetas[i].matricula) === String(clave)) { t = E.tarjetas[i]; break; }
    if (!t) { t = { cancha: c.id, matricula: String(clave), hoyos: new Array(18).fill(null) }; E.tarjetas.push(t); }
  }
  t.hoyos[UI.hoyo] = nuevo;

  if (TEST) {
    testCambio(Object.assign({ g: 1, hoyo: UI.hoyo + 1, golpes: nuevo },
      esLado ? { partido: m.id, lado: clave } : { cancha: c.id, matricula: String(clave) }));
    guardarUI(); pintar(); return;
  }
  guardarLS(LS.est, E);

  var item = esLado ? { partido: m.id, lado: clave } : { cancha: c.id, matricula: String(clave) };
  COLA = COLA.filter(function (x) {
    var mismo = esLado ? (x.partido === m.id && (x.lado || '') === clave)
                       : (x.cancha === c.id && !x.partido && String(x.matricula) === String(clave));
    return !(mismo && x.hoyo === UI.hoyo + 1);
  });
  COLA.push(Object.assign({ hoyo: UI.hoyo + 1, golpes: nuevo }, item));
  guardarLS(LS.cola, COLA);
  guardarUI(); pintar();
  sincronizar();
}

function anotarGolpe(a, v) {
  var c = canchaActual(), y = yo();
  if (!c || !y || !puedeEditar(y.matricula)) return;
  var fs = esFoursomes(c, y);
  var arr = fs ? tarjetaEquipo(fs.m.id, fs.lado) : hoyosDe(c.id, y.matricula);
  var par = Number(c.par[UI.hoyo]) || 4, act = arr[UI.hoyo];
  var nuevo;
  if (a === 'borrar') nuevo = null;
  else if (a === 'set') nuevo = Math.max(1, Number(v));
  else if (a === 'mas') nuevo = (act == null ? par : act + 1);
  else nuevo = (act == null ? par : Math.max(1, act - 1));

  // 1) se aplica al instante en el celular
  var t = null, i;
  if (fs) {
    E.tarjetasEquipo = E.tarjetasEquipo || [];
    for (i = 0; i < E.tarjetasEquipo.length; i++)
      if (E.tarjetasEquipo[i].partido === fs.m.id && E.tarjetasEquipo[i].lado === fs.lado) { t = E.tarjetasEquipo[i]; break; }
    if (!t) { t = { partido: fs.m.id, lado: fs.lado, hoyos: new Array(18).fill(null) }; E.tarjetasEquipo.push(t); }
  } else {
    for (i = 0; i < E.tarjetas.length; i++)
      if (E.tarjetas[i].cancha === c.id && String(E.tarjetas[i].matricula) === String(y.matricula)) { t = E.tarjetas[i]; break; }
    if (!t) { t = { cancha: c.id, matricula: String(y.matricula), hoyos: new Array(18).fill(null) }; E.tarjetas.push(t); }
  }
  t.hoyos[UI.hoyo] = nuevo;
  if (TEST) {
    testCambio(Object.assign({ g: 1, hoyo: UI.hoyo + 1, golpes: nuevo },
      fs ? { partido: fs.m.id, lado: fs.lado } : { cancha: c.id, matricula: String(y.matricula) }));
    if (a === 'set' && UI.hoyo < 17) UI.hoyo++;
    guardarUI(); pintar();
    return;
  }
  guardarLS(LS.est, E);

  // 2) se encola y se sube cuando haya señal
  var clave = fs ? { partido: fs.m.id, lado: fs.lado } : { cancha: c.id, matricula: String(y.matricula) };
  COLA = COLA.filter(function (x) {
    var mismo = fs ? (x.partido === fs.m.id && (x.lado || '') === fs.lado)
                   : (x.cancha === c.id && !x.partido && String(x.matricula) === String(y.matricula));
    return !(mismo && x.hoyo === UI.hoyo + 1);
  });
  COLA.push(Object.assign({ hoyo: UI.hoyo + 1, golpes: nuevo }, clave));
  guardarLS(LS.cola, COLA);

  if (a === 'set' && UI.hoyo < 17) UI.hoyo++;
  guardarUI(); pintar();
  sincronizar();
}

/* Scramble: golpes y salida del hoyo actual, en la tarjeta del propio equipo.
   Cada cambio viaja con los dos datos del hoyo, así no se pisan en la cola. */
function anotarScramble(op, v) {
  var c = canchaActual(), y = yo();
  if (!c || !y) return;
  var l = lineaSel(c.id).l, m = l && l.ms[0], lado = l && l.lado;
  if (!m || !lado) return;
  var t = tarjetaEquipoObj(m.id, lado, true);
  if (!t.salidas) t.salidas = new Array(18).fill(null);
  var i = UI.hoyo, par = Number(c.par[i]) || 4, act = t.hoyos[i], avanzar = false;
  if (op === 'salida') {
    if (t.salidas[i] !== String(v)) {
      // cupo: que a los otros les queden hoyos para su mínimo de salidas
      var N9 = hoyosCancha(c), usadas = 0;
      for (var q = 0; q < N9; q++) if (q !== i && t.salidas[q] === String(v)) usadas++;
      if (usadas >= topeSalidas(N9, l.ms[0][lado].length)) return;
    }
    t.salidas[i] = (t.salidas[i] === String(v)) ? null : String(v);
  }
  else if (op === 'borrar') t.hoyos[i] = null;
  else if (op === 'set') { t.hoyos[i] = Math.max(1, Number(v)); avanzar = !!t.salidas[i]; }
  else if (op === 'mas') t.hoyos[i] = (act == null ? par : act + 1);
  else t.hoyos[i] = (act == null ? par : Math.max(1, act - 1));
  if (avanzar && i < hoyosCancha(c) - 1) UI.hoyo++;

  if (TEST) {
    testCambio({ g: 1, partido: m.id, lado: lado, hoyo: i + 1, golpes: t.hoyos[i], salida: t.salidas[i] || '' });
    guardarUI(); pintar(); return;
  }
  guardarLS(LS.est, E);
  COLA = COLA.filter(function (x) { return !(x.partido === m.id && (x.lado || '') === lado && x.hoyo === i + 1); });
  COLA.push({ partido: m.id, lado: lado, hoyo: i + 1, golpes: t.hoyos[i], salida: t.salidas[i] || '' });
  guardarLS(LS.cola, COLA);
  guardarUI(); pintar();
  sincronizar();
}

function exportar() {
  var f = ['Dia,Cancha,Matricula,Jugador,HCP,' + Array.apply(null, Array(18)).map(function (_, i) { return 'H' + (i + 1); }).join(',') + ',Bruto,Neto,Puntos'];
  E.canchas.forEach(function (c) {
    E.jugadores.forEach(function (j) {
      var r = calc(c, j); if (!r.thru) return;
      f.push([c.dia, '"' + c.nombre.replace(/"/g, '""') + '"', j.matricula, '"' + j.nombre.replace(/"/g, '""') + '"', j.handicap]
        .concat(r.hoyos.map(function (x) { return x.g == null ? '' : x.g; }))
        .concat([r.bruto, r.neto, r.pts]).join(','));
    });
  });
  var texto = f.join('\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  a.download = 'golf-tour-mdq.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

function subirFoto(file, mat) {
  if (!file || !/^image\//.test(file.type)) { alert('Elegí una imagen.'); return; }
  var fr = new FileReader();
  fr.onload = function () {
    var img = new Image();
    img.onload = function () {
      try {
        var L = 320, cv = document.createElement('canvas'); cv.width = L; cv.height = L;
        var ctx = cv.getContext('2d'), lado = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - lado) / 2, (img.height - lado) / 2, lado, lado, 0, 0, L, L);
        var datos = cv.toDataURL('image/jpeg', 0.75);
        var c = { accion: 'foto', foto: datos };
        if (mat) c.matricula = mat;     // la foto de otro jugador: cualquiera puede cargarla
        accionar(c);
      } catch (e) { alert('No se pudo procesar esa imagen. Probá con otra.'); }
    };
    img.onerror = function () { alert('No se pudo abrir esa imagen. Probá con otra.'); };
    img.src = fr.result;
  };
  fr.onerror = function () { alert('No se pudo leer el archivo.'); };
  fr.readAsDataURL(file);
}
function probarConexion(boton) {
  boton.textContent = 'Probando…';
  pedir({ accion: 'ping' }).then(function (res) {
    boton.textContent = 'Probar la conexión con la planilla';
    alert(res && res.ok ? '✅ La planilla responde bien. El problema no es la conexión.'
                        : '⚠️ Respondió pero con un error: ' + JSON.stringify(res));
  }, function (err) {
    boton.textContent = 'Probar la conexión con la planilla';
    alert('❌ ' + textoError((err && err.message) || 'sin_conexion') +
      (err && err.detalle ? '\n\nLo que contestó Google:\n' + err.detalle : ''));
  });
}
function textoInfo() {
  if (!navigator.onLine) return 'Sin señal. Podés seguir cargando: los golpes quedan guardados en el celular y se suben solos cuando vuelva la conexión.';
  return 'En vivo: cada golpe que cargás se sube a la planilla y aparece en el celular de todos.';
}

/* ============ arranque ============ */
function arrancarReloj() {
  if (reloj) clearInterval(reloj);
  /* Mientras se juega (pestañas Cargar, Ryder y Medal) se actualiza cada 12 s,
     así todos ven en vivo lo que anota cualquiera; en el resto, cada 30 s. */
  var ultimo = Date.now();
  reloj = setInterval(function () {
    if (document.hidden || !navigator.onLine) return;
    var vivo = (UI.tab === 'cargar' || UI.tab === 'ryder' || UI.tab === 'posiciones');
    if (TEST) {
      if (Date.now() - ultimo < (vivo ? 6000 : 20000)) return;
      ultimo = Date.now(); testSubir(); return;
    }
    if (!SES) return;
    if (Date.now() - ultimo < (vivo ? 10000 : 30000)) return;
    ultimo = Date.now();
    // Antes, si quedaba un golpe trabado en la cola, este dispositivo dejaba de
    // traer lo que cargaban los demás. Ahora primero sube y después trae siempre.
    var subir = COLA.length ? sincronizar() : Promise.resolve();
    subir.then(function () { return traerEstado(); }).then(pintar, function () {});
  }, 2000);
}
window.addEventListener('online', function () {
  pintar();
  if (TEST) { testSubir(); return; }
  sincronizar().then(traerEstado).then(pintar, function () {});
});
window.addEventListener('offline', pintar);
document.addEventListener('visibilitychange', function () {
  if (document.hidden || !navigator.onLine) return;
  if (TEST) { testSubir(); return; }
  if (SES) sincronizar().then(function () { return traerEstado(); }).then(pintar, function () {});
});

/* Al abrir, la app arranca en la copa (datos reales, pestaña Ryder → General), no en el
   testeo (Andres, 20/11). El testeo se prende con su botón; lo cargado ahí queda guardado. */
TEST = false; guardarLS('gtm-test-on', false);
UI.tab = 'cargar'; UI.canchaRyder = 'general'; UI.modoCarga = null; UI.armando = null;
if (TEST) {
  PROD = E;
  E = leerLS('gtm-test-v82', null) || generarTest();
  if (!UI.yoTest) UI.yoTest = (E.jugadores.filter(function (j) { return j.rol === 'admin'; })[0] || E.jugadores[0]).matricula;
  refrescarProd();
}
if (E && E.canchas) E.canchas = ordenarCanchas(E.canchas);
pintar();
if (SES && !TEST) {
  arrancarReloj();
  sincronizar().then(function () { return traerEstado(); }).then(pintar, function () { pintar(); });
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); revisarAvisos(); });
} else revisarAvisos();
})();
