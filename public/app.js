/* Controlo de Validades — lê os relatórios gerados pela app de conferência
   e junta tudo numa lista ordenada pela data mais próxima de vencer.
   Tudo corre no telemóvel. Nenhum dado sai do aparelho. */

/* ───────────────────────── 1. Leitor do relatório ────────────────────────
   O PDF é gerado pela app de conferência, por isso as colunas estão sempre
   nos mesmos sítios. Medidas em pontos (a app de conferência desenha em mm).
   Dentro da coluna do produto, o tamanho da letra distingue as três linhas:
   9,5 = nome do produto · 7,5 = PLU e lote · 8,5 = avisos e incidências.   */

const COL = { num: [38, 62], prod: [62, 300], cad: [295, 340],
              cx: [370, 402], un: [402, 448], est: [448, 560] };
const em = (x, [a, b]) => x >= a && x < b;
const TAM = { nome: 9.2, plu: 8.0, aviso: 8.8 };          // limiares, não valores exactos

function linhasDaPagina(items) {
  const m = new Map();
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = Math.round(it.transform[5]);
    if (!m.has(y)) m.set(y, []);
    m.get(y).push({ x: it.transform[4], t: it.transform[0], s: it.str.trim() });
  }
  return [...m.entries()].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x));
}

/** Junta pedaços encostados (o kerning do PDF parte palavras). */
function texto(parts) {
  return parts.map(p => p.s).join(' ').replace(/\s+/g, ' ').trim();
}

async function lerRelatorio(ficheiro) {
  const buf = await ficheiro.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
  const cab = {}, itens = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const pagina = await pdf.getPage(p);
    const linhas = linhasDaPagina((await pagina.getTextContent()).items);
    const plano = linhas.map(texto).join('\n');

    if (!cab.albaran)   { const m = plano.match(/Albar[áa]n:\s*(\S+)/i);                    if (m) cab.albaran   = m[1]; }
    if (!cab.proveedor) { const m = plano.match(/(?:Proveedor|Fornecedor):\s*(.+)/i);       if (m) cab.proveedor = m[1].trim(); }
    if (!cab.fecha)     { const m = plano.match(/(?:Fecha del albar[áa]n|Data do albar[áa]n):\s*(\d{2}\/\d{2}\/\d{4})/i); if (m) cab.fecha = m[1]; }

    for (const linha of linhas) {
      const n = linha.find(r => em(r.x, COL.num) && /^\d+$/.test(r.s));
      const nome = linha.filter(r => em(r.x, COL.prod) && r.t >= TAM.nome);

      if (n && nome.length) {                                   // linha principal de produto
        const val = linha.find(r => em(r.x, COL.cad));
        const cx  = linha.find(r => em(r.x, COL.cx));
        const un  = linha.find(r => em(r.x, COL.un));
        const est = linha.filter(r => em(r.x, COL.est));
        itens.push({
          produto: texto(nome),
          caducidad: /^\d{2}\/\d{2}\/\d{4}$/.test(val?.s || '') ? val.s : null,
          cajas: cx ? cx.s : null,
          unidades: un ? un.s : null,
          estado: /INCID/i.test(texto(est)) ? 'incidencia' : 'ok',
          plu: null, lote: null
        });
        continue;
      }

      const ult = itens[itens.length - 1];
      if (!ult) continue;
      for (const r of linha) {
        if (!em(r.x, COL.prod)) continue;
        if (r.t >= TAM.nome) ult.produto = (ult.produto + ' ' + r.s).replace(/\s+/g, ' ').trim();
        else if (r.t < TAM.plu) {                               // PLU 7264 · Lote 784858
          const m = r.s.match(/PLU\s+(\S+)(?:\s*·\s*(?:Lote|Lot)\s+(\S+))?/i);
          if (m) { ult.plu = m[1]; ult.lote = m[2] || null; }
        }
      }
    }
  }
  if (!itens.length) throw new Error('SEM_LINHAS');
  return { ...cab, itens };
}

/** Aceita também um .json, para quando a app de conferência passar a exportar dados. */
function lerJSON(txt) {
  const d = JSON.parse(txt);
  const src = d.itens || d.lineas || (Array.isArray(d) ? d : null);
  if (!src) throw new Error('SEM_LINHAS');
  return {
    albaran: d.albaran || null, proveedor: d.proveedor || null, fecha: d.fecha || null,
    itens: src.map(l => ({
      produto: l.produto || l.producto || '', plu: l.plu || null, lote: l.lote || null,
      caducidad: l.realCaducidad || l.caducidad || null,
      cajas: l.realCajas ?? l.cajas ?? null, unidades: l.realCantidad ?? l.cantidad ?? null,
      estado: l.estado === 'incidencia' ? 'incidencia' : 'ok'
    }))
  };
}

const paraISO = d => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

/** Dias até caducar: negativo já passou, null sem data. */
function dias(it) {
  const iso = paraISO(it.caducidad);
  if (!iso) return null;
  const [a, m, d] = iso.split('-').map(Number), h = new Date();
  return Math.round((Date.UTC(a, m - 1, d) - Date.UTC(h.getFullYear(), h.getMonth(), h.getDate())) / 864e5);
}
function grupo(it) {
  const n = dias(it);
  return n == null ? 'semdata' : n < 0 ? 'vencidos' : n === 0 ? 'hoje'
       : n <= 7 ? 'sem7' : n <= 30 ? 'sem30' : 'depois';
}
const ORDEM = ['vencidos', 'hoje', 'sem7', 'sem30', 'depois', 'semdata'];

const normCar = c => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const norm = s => [...String(s ?? '')].map(normCar).join('');
// um código de barras pode chegar com ou sem zeros à esquerda (UPC-12 / EAN-13): compara-se sem eles
const termos = () => norm(busca).split(/\s+/).filter(Boolean).map(x => /^\d{8,14}$/.test(x) ? x.replace(/^0+/, '') : x);

function realce(s) {
  const cs = [...String(s ?? '')], t = termos();
  if (!t.length) return esc(cs.join(''));
  const ns = cs.map(normCar);
  if (ns.some(c => c.length !== 1)) return esc(cs.join(''));
  const n = ns.join(''), marc = new Array(cs.length).fill(false);
  for (const x of t) for (let p = n.indexOf(x); p >= 0; p = n.indexOf(x, p + 1))
    for (let k = p; k < p + x.length; k++) marc[k] = true;
  let out = '';
  cs.forEach((c, k) => { if (marc[k] && !marc[k - 1]) out += '<mark>'; out += esc(c); if (marc[k] && !marc[k + 1]) out += '</mark>'; });
  return out;
}

/* ───────────────────────── 2. Idiomas ──────────────────────────────────── */

const I18N = {
  es: { locale: 'es-ES', appTitle: 'Control de Caducidades', backAria: 'Volver', langAria: 'Idioma',
    loginTitle: 'Control de Caducidades', loginHint: 'Introduce tu usuario y contraseña.',
    userPh: 'Usuario', loginPh: 'Contraseña', loginBtn: 'Entrar', loginErr: 'Usuario o contraseña incorrectos.',
    loginLock: m => `Demasiados intentos. Prueba de nuevo dentro de ${m} min.`,
    logout: 'Salir', forbidden: 'Solo un administrador puede hacer esto.',
    usersBtn: 'Cuenta', accountTitle: 'Mi cuenta', usersTitle: 'Usuarios',
    myPass: 'Cambiar mi contraseña', curPassPh: 'Contraseña actual', savePass: 'Guardar contraseña',
    passSaved: 'Contraseña cambiada.', newUser: 'Nuevo usuario',
    newPassPh: 'Contraseña (mín. 6 caracteres)', roleAdmin: 'Administrador', roleStock: 'Reponedor',
    createBtn: 'Crear usuario', setPass: 'Contraseña', del: 'Eliminar', you: '(tú)',
    avatarChange: 'Cambiar foto', avatarRemove: 'Quitar foto', avatarErr: 'No se ha podido guardar la foto.',
    promptPass: n => `Nueva contraseña para ${n} (mín. 6 caracteres):`,
    confirmDelUser: n => `¿Eliminar el usuario ${n}?`,
    userCreated: n => `Usuario ${n} creado.`, passChanged: n => `Contraseña de ${n} cambiada.`,
    uErr: { nome_invalido: 'Usuario: 2 a 32 letras, números, punto, guion o guion bajo.',
            senha_curta: 'La contraseña debe tener al menos 6 caracteres.',
            nome_em_uso: 'Ya existe un usuario con ese nombre.',
            ultimo_admin: 'Tiene que quedar al menos un administrador.',
            a_si_mesmo: 'No puedes eliminar tu propio usuario.',
            senha_atual_errada: 'La contraseña actual no es correcta.',
            outro: 'No se ha podido guardar.' },
    offline: 'Sin conexión con el servidor.', retry: 'Reintentar',
    gVenc: 'Vencidos', gHoje: 'Hoy', t7: '7 días', tAll: 'Total',
    searchPh: 'Buscar producto, PLU o lote', searchAria: 'Buscar producto', clearAria: 'Borrar búsqueda',
    importBtn: '+ Importar informe', importTitle: 'Importar informe',
    importHint: 'Elige el informe PDF que generó la app de revisión.<br>Puedes seleccionar varios a la vez.',
    pickBtn: 'Abrir archivo', reading: 'Leyendo…', sending: 'Guardando…',
    srcTitle: 'Informes importados', noSrc: 'Todavía no has importado ningún informe.',
    srcLine: (n, ab, f) => `${n === 1 ? '1 producto' : n + ' productos'} · ${ab} en tienda${f ? ' · ' + f : ''}`,
    remove: 'Quitar', confirmRemove: a => `¿Quitar el albarán ${a}? Sus productos salen de la lista, salvo los que también llegaron en otro albarán: esos se quedan.`,
    removedRes: (n, m) => `${n} quitados de la lista. ${m === 1 ? '1 se queda' : `${m} se quedan`} porque también llegó en otro albarán.`,
    vazio: 'Aún no hay productos.<br>Importa un informe para empezar.',
    semResultado: q => `Ningún producto encontrado para “${q}”.`, semFiltro: 'Nada en este filtro.',
    gTit: { vencidos: 'Vencidos', hoje: 'Caducan hoy', sem7: 'Esta semana', sem30: 'Este mes',
            depois: 'Más adelante', semdata: 'Sin caducidad' },
    quando: n => n < 0 ? (n === -1 ? 'Venció hace 1 día' : `Venció hace ${-n} días`)
      : n === 0 ? 'Caduca hoy' : n === 1 ? 'Queda 1 día' : `Quedan ${n} días`,

    noteBtn: 'Comentar', noteTitle: 'Comentario', noteHint: 'Solo para control interno: no cambia nada en la lista.',
    notePh: 'Escribe un comentario…', noteSave: 'Guardar', noteDel: 'Borrar', noteBy: (n, d) => `${n} · ${d}`,
    noteEdit: 'Editar comentario', noteErr: 'No se ha podido guardar el comentario.',
    dateEdit: 'Cambiar la caducidad', dateTitle: 'Cambiar caducidad',
    dateHint: 'Corrige la fecha si la del albarán está mal. Queda registrada la fecha original y quién la cambió.',
    dateSave: 'Guardar', dateOrig: d => `Volver a ${d}`, dateErr: 'No se ha podido cambiar la caducidad.',
    dateDup: d => d ? `Ya está en la lista con caducidad ${d}.` : 'Ya está en la lista sin caducidad.',
    dateWas: (d, n, q) => `Antes ${d} · cambiada por ${n} · ${q}`,
    dscAria: d => `Marcar descuento del ${d} %`, dscBy: (d, n, q) => `Descuento ${d} % · ${n} · ${q}`,
    dscErr: 'No se ha podido marcar el descuento.',
    noExp: 'Sin caducidad', out: 'Vendido', outDone: p => `“${p}” marcado como vendido`, undo: 'Deshacer',
    qty: (cx, un) => [cx && `${cx} cj`, un && `${un} ud`].filter(Boolean).join(' · '),
    alb: 'Albarán', lot: 'Lote', fotoAria: p => `Foto de ${p}`,
    resTitle: 'Resultado de la importación', resNew: n => `${n} productos nuevos`, resUpd: n => `${n} actualizados`,
    resAlb: a => `Albarán ${a}`,
    pvTitle: 'Revisa antes de incluir', pvHint: 'Quita lo que no necesitas controlar (por ejemplo, carne que se vende enseguida). Lo quitado no entra en la lista, pero queda en el historial del albarán.',
    pvCatAlb: 'Categoría para todo el albarán:', pvCatPick: '— Elegir —', pvCatNone: 'Sin categoría',
    pvAll: 'Todos', pvNoExp: 'Sin caducidad', pvOutNoExp: n => n === 1 ? 'Quitar el que no tiene caducidad' : `Quitar los ${n} sin caducidad`,
    pvInNoExp: n => n === 1 ? 'Volver a incluir el que no tiene caducidad' : `Volver a incluir los ${n} sin caducidad`,
    pvSearch: 'Buscar en el albarán', pvOut: 'Quitar', pvIn: 'Incluir', pvAlready: 'Ya en la lista',
    pvCount: (n, m) => `${n} de ${m} se incluirán`, pvGo: n => `Incluir en la lista (${n})`, pvNone: 'Nada que coincida.',
    resOut: n => n === 1 ? '1 quitado en la revisión' : `${n} quitados en la revisión`,
    errLines: 'No se ha reconocido ningún producto en este archivo. ¿Es un informe de la app de revisión?',
    errRead: 'No se ha podido leer el archivo.', errNet: 'No se ha podido guardar en el servidor.',
    errDup: a => `Informe no anexado: el albarán ${a} está duplicado.`,
    errNoAlb: 'No se ha encontrado el número de albarán en el archivo, así que no se puede comprobar si está repetido.',
    errFoto: 'No se ha podido guardar la foto.',
    photoCam: 'Cambiar con la cámara', photoGal: 'Elegir de la galería', photoDel: 'Eliminar foto',
    cancel: 'Cancelar', confirmDelPhoto: p => `¿Eliminar la foto de “${p}”?`,
    photoBy: (n, d) => `Foto de ${n} · ${d}`,
    soldBtn: 'Vendidos', soldTitle: 'Vendidos', soldNote: 'Los últimos 300 marcados como vendidos.',
    soldEmpty: 'Todavía no se ha marcado nada como vendido.', soldBy: (n, d) => `Vendido por ${n} · ${d}`,
    soldWhen: d => `Vendido · ${d}`, restore: 'Deshacer',
    delBtn: 'Eliminar', delTitle: '¿Eliminar este producto de la lista?',
    delText: 'Se borra de la lista sin pasar por vendidos y no se puede deshacer. Úsalo solo para errores.',
    delDone: p => `“${p}” eliminado de la lista`, delErr: 'No se ha podido eliminar.',
    sellTitle: '¿Dar de baja este producto?',
    sellText: 'Se marcará como vendido y saldrá de la lista de caducidades. Podrás deshacerlo durante unos segundos.',
    sellYes: 'Dar de baja',
    addAria: 'Añadir producto', addTitle: 'Añadir producto',
    addScanTitle: '1. Código de barras', scanBtn: 'Escanear con la cámara', scanPhotoBtn: 'Hacer foto del código',
    eanPh: 'O escribe el código (EAN)', eanSearch: 'Buscar',
    scanHintLive: 'Apunta al código de barras del envase. Se lee solo.',
    scanHintPhoto: 'Haz una foto del código de barras, bien de cerca y con luz.',
    scanNoLive: 'La cámara en directo necesita HTTPS. Usa la foto del código.',
    scanReading: 'Leyendo el código…', scanFail: 'No se ha podido leer el código. Prueba otra foto o escríbelo.',
    scanCamErr: 'No se ha podido abrir la cámara.', scanAria: 'Escanear código de barras', scanAim: 'Apunta al código de barras',
    eanBad: 'Código no válido. Revisa los números.',
    eanKnown: e => `Código ${e} reconocido.`,
    eanNew: e => `Código ${e} nuevo: elige a qué producto pertenece o crea uno. Se recordará para la próxima vez.`,
    addProdTitle: '2. Producto', prodSearchPh: 'Buscar por nombre o PLU',
    prodNone: 'Ningún producto encontrado.', newProdHint: '¿No está en la lista? Créalo con el nombre y el PLU de la etiqueta. Si ese PLU ya llegó en un albarán, se usa ese producto.',
    newProdPh: 'Nombre del producto nuevo', newProdBtn: 'Crear', newBadge: 'Nuevo', change: 'Cambiar',
    addDataTitle: '3. Caducidad y cantidad', expLabel: 'Caducidad', lotLabel: 'Lote (opcional)',
    boxLabel: 'Cajas (opcional)', unitLabel: 'Unidades (opcional)', addBtn: 'Añadir a la lista',
    expMissing: 'Indica la caducidad o marca «Sin caducidad».',
    added: p => `Añadido: ${p}. Puedes escanear el siguiente.`,
    dupNo: (p, d) => `No añadido: «${p}» ya está en la lista con caducidad ${d}.`, dupNoDate: p => `No añadido: «${p}» ya está en la lista sin caducidad.`,
    resIgn: n => n === 1 ? '1 ignorado (ya en la lista con la misma caducidad)' : `${n} ignorados (ya en la lista con la misma caducidad)`,
    catAll: 'Todas', catNone: 'Sin categoría', catsTitle: 'Categorías', newCat: 'Nueva categoría',
    catNamePh: 'Nombre (ej. Congelados)', createCatBtn: 'Crear categoría', catLabel: 'Categoría', save: 'Guardar',
    catProducts: n => n === 1 ? '1 producto' : `${n} productos`,
    catDelTitle: n => `¿Eliminar la categoría «${n}»?`,
    catDelText: k => k ? `Los ${k} productos de esta categoría quedarán sin categoría. No se borra ningún producto.` : 'No hay productos en esta categoría.',
    catSaved: 'Categoría guardada.', catCreated: n => `Categoría «${n}» creada.`,
    catErr: { nome_invalido: 'El nombre debe tener al menos 2 letras.', nome_em_uso: 'Ya existe una categoría con ese nombre.' },
    cores: { azul: 'Azul', ambar: 'Ámbar', verde: 'Verde', vermelho: 'Rojo', roxo: 'Morado', cinza: 'Gris' },
    classTitle: 'Clasificar productos', classBanner: n => n === 1 ? '1 producto sin categoría' : `${n} productos sin categoría`,
    classBtn: 'Clasificar', classLeft: n => n === 1 ? 'Falta 1 producto por clasificar. Un toque en la categoría y pasa al siguiente.' : `Faltan ${n} productos por clasificar. Un toque en la categoría y pasa al siguiente.`,
    classDone: 'Todos los productos de la lista tienen categoría.', backList: 'Volver a la lista',
    classAll: n => `Poner los ${n} que faltan en:`, classAllConfirm: (n, c) => `¿Poner los ${n} productos que faltan en «${c}»?`,
    classImport: n => n === 1 ? 'Clasificar 1 producto sin categoría' : `Clasificar ${n} productos sin categoría`,
    pickCat: 'Elegir categoría',
    prodsBtn: 'Productos', prodsTitle: 'Productos', catalogSearchPh: 'Buscar por nombre, PLU o EAN',
    cfAll: 'Todos', cfNoPhoto: 'Sin foto', cfNoEan: 'Sin EAN', cfNoCat: 'Sin categoría', cfManual: 'Creados a mano',
    cTotal: (n, mostr) => (n === 1 ? '1 producto' : `${n} productos`) + (mostr < n ? ` · se muestran ${mostr}, busca para afinar` : ''),
    cEntradas: n => n === 1 ? '1 entrada' : `${n} entradas`, cUltima: d => `última ${d}`,
    cManual: 'Sin PLU', cEdit: 'Editar', cEans: 'Códigos EAN', cNoEans: 'Ningún EAN vinculado todavía.',
    cAddEanPh: 'Escanea o escribe un EAN', cAddEan: 'Vincular', cEanAdded: 'EAN vinculado.',
    cEanOther: p => `Ese EAN ya es de «${p}». ¿Pasarlo a este producto?`, cEanMove: 'Pasar a este',
    cUnlink: e => `¿Desvincular el EAN ${e}?`, cUnlinkYes: 'Desvincular',
    offFound: 'Foto encontrada en Open Food Facts', offUse: 'Se guardará con el producto.', offSkip: 'No usar',
    offUseBtn: 'Usar esta foto', offNameHint: n => `Sugerencia de Open Food Facts: ${n}`,
    offBtn: 'Buscar foto en Open Food Facts', offOk: 'Foto de Open Food Facts guardada.', offNone: 'Open Food Facts no tiene foto de este producto.',
    offDown: 'Open Food Facts no responde. Prueba más tarde.',
    offBulk: n => `Buscar fotos en Open Food Facts (${n} con EAN sin foto)`, offBulkRun: (f, n) => `Buscando… ${f} encontradas`,
    offBulkDone: (f, n) => `Open Food Facts: ${f} fotos nuevas de ${n} productos buscados.`,
    cDel: 'Eliminar producto', cDelTitle: '¿Eliminar este producto de la base?',
    cDelText: (n, manual) => [n ? (n === 1 ? 'También sale de la lista 1 artículo.' : `También salen de la lista ${n} artículos.`) : '',
      'Se borran la foto y los EAN. El historial de vendidos se queda.',
      manual ? '' : 'Si este PLU vuelve en un albarán, se registra de nuevo, sin foto ni EAN.'].filter(Boolean).join(' '),
    cDeleted: p => `«${p}» eliminado de la base.`,
    cFuseTitle: 'Vincular al PLU del albarán', cFuseHint: 'Este producto se creó a mano y no tiene PLU. Escribe su PLU (está en la etiqueta y en el albarán): la foto, los EAN, la categoría y los lotes pasan a ese PLU, y los próximos albaranes ya los traen.',
    cFusePh: 'PLU', cFuseBtn: 'Vincular', cFuseConfirm: p => `¿Pasar este producto al PLU ${p}?`,
    cFuseText: 'La foto, los EAN, la categoría y los lotes pasan a ese PLU. Si ese PLU ya tiene foto, se queda la suya.',
    cFused: (p, n) => `Vinculado al PLU ${p} (${n}).`,
    cErr: { ean_invalido: 'EAN no válido.', plu_invalido: 'PLU no válido.', nao_manual: 'Solo se pueden vincular productos creados a mano.' },
    newPluPh: 'PLU de la etiqueta (opcional)', newPluBad: 'PLU no válido: usa solo números y letras.', newNameReq: 'Escribe el nombre del producto (ese PLU aún no existe).', catReq: 'Categoría (obligatoria)', catChoose: '— Elige la categoría —',
    catMissing: 'Elige la categoría del producto.',
    addedBy: n => `Añadido por ${n}`,
    prodPhotoCam: 'Hacer foto', prodPhotoGal: 'Galería', prodPhotoAria: 'Foto del producto',
    prodPhotoNoteNew: 'La foto se guarda al añadir el producto a la lista.',
    prodPhotoNoteSwap: 'La foto nueva sustituye a la actual al añadir a la lista.',
    addedNoPhoto: p => `Añadido: ${p}, pero no se ha podido guardar la foto. Puedes ponerla desde la lista.`,
    addErr: { ean_invalido: 'Código no válido.', sem_produto: 'Elige o crea un producto.',
              data_invalida: 'La fecha no es válida.', produto_desconhecido: 'Ese producto ya no existe.',
              sem_categoria: 'Elige la categoría del producto.' },
  },
  pt: { locale: 'pt-BR', appTitle: 'Controlo de Validades', backAria: 'Voltar', langAria: 'Idioma',
    loginTitle: 'Controlo de Validades', loginHint: 'Introduza o seu utilizador e palavra-passe.',
    userPh: 'Utilizador', loginPh: 'Palavra-passe', loginBtn: 'Entrar', loginErr: 'Utilizador ou palavra-passe errados.',
    loginLock: m => `Tentativas a mais. Tente de novo daqui a ${m} min.`,
    logout: 'Sair', forbidden: 'Só um administrador pode fazer isto.',
    usersBtn: 'Conta', accountTitle: 'Minha conta', usersTitle: 'Utilizadores',
    myPass: 'Trocar a minha senha', curPassPh: 'Senha atual', savePass: 'Guardar senha',
    passSaved: 'Senha alterada.', newUser: 'Novo utilizador',
    newPassPh: 'Palavra-passe (mín. 6 caracteres)', roleAdmin: 'Administrador', roleStock: 'Estoquista',
    createBtn: 'Criar utilizador', setPass: 'Senha', del: 'Eliminar', you: '(você)',
    avatarChange: 'Trocar foto', avatarRemove: 'Remover foto', avatarErr: 'Não foi possível guardar a foto.',
    promptPass: n => `Nova palavra-passe para ${n} (mín. 6 caracteres):`,
    confirmDelUser: n => `Eliminar o utilizador ${n}?`,
    userCreated: n => `Utilizador ${n} criado.`, passChanged: n => `Palavra-passe de ${n} alterada.`,
    uErr: { nome_invalido: 'Utilizador: 2 a 32 letras, números, ponto, hífen ou sublinhado.',
            senha_curta: 'A palavra-passe tem de ter pelo menos 6 caracteres.',
            nome_em_uso: 'Já existe um utilizador com esse nome.',
            ultimo_admin: 'Tem de ficar pelo menos um administrador.',
            a_si_mesmo: 'Não pode eliminar o seu próprio utilizador.',
            senha_atual_errada: 'A senha atual está errada.',
            outro: 'Não foi possível guardar.' },
    offline: 'Sem ligação ao servidor.', retry: 'Tentar de novo',
    gVenc: 'Vencidos', gHoje: 'Hoje', t7: '7 dias', tAll: 'Total',
    searchPh: 'Pesquisar produto, PLU ou lote', searchAria: 'Pesquisar produto', clearAria: 'Limpar pesquisa',
    importBtn: '+ Importar relatório', importTitle: 'Importar relatório',
    importHint: 'Escolha o relatório PDF gerado pela app de conferência.<br>Pode selecionar vários de uma vez.',
    pickBtn: 'Abrir arquivo', reading: 'Lendo…', sending: 'A guardar…',
    srcTitle: 'Relatórios importados', noSrc: 'Ainda não importou nenhum relatório.',
    srcLine: (n, ab, f) => `${n === 1 ? '1 produto' : n + ' produtos'} · ${ab} em loja${f ? ' · ' + f : ''}`,
    remove: 'Remover', confirmRemove: a => `Remover o albarán ${a}? Os produtos dele saem da lista, menos os que também chegaram noutro albarán: esses ficam.`,
    removedRes: (n, m) => `${n} removidos da lista. ${m === 1 ? '1 fica' : `${m} ficam`} porque também chegou noutro albarán.`,
    vazio: 'Ainda não há produtos.<br>Importe um relatório para começar.',
    semResultado: q => `Nenhum produto encontrado para “${q}”.`, semFiltro: 'Nada neste filtro.',
    gTit: { vencidos: 'Vencidos', hoje: 'Vencem hoje', sem7: 'Esta semana', sem30: 'Este mês',
            depois: 'Mais adiante', semdata: 'Sem validade' },
    quando: n => n < 0 ? (n === -1 ? 'Venceu há 1 dia' : `Venceu há ${-n} dias`)
      : n === 0 ? 'Vence hoje' : n === 1 ? 'Falta 1 dia' : `Faltam ${n} dias`,

    noteBtn: 'Comentar', noteTitle: 'Comentário', noteHint: 'Só para controlo interno: não muda nada na lista.',
    notePh: 'Escreva um comentário…', noteSave: 'Salvar', noteDel: 'Apagar', noteBy: (n, d) => `${n} · ${d}`,
    noteEdit: 'Editar comentário', noteErr: 'Não foi possível salvar o comentário.',
    dateEdit: 'Mudar a validade', dateTitle: 'Mudar validade',
    dateHint: 'Corrija a data se a do albarán estiver errada. Fica registrada a data original e quem mudou.',
    dateSave: 'Salvar', dateOrig: d => `Voltar para ${d}`, dateErr: 'Não foi possível mudar a validade.',
    dateDup: d => d ? `Já está na lista com validade ${d}.` : 'Já está na lista sem validade.',
    dateWas: (d, n, q) => `Antes ${d} · mudada por ${n} · ${q}`,
    dscAria: d => `Marcar desconto de ${d} %`, dscBy: (d, n, q) => `Desconto ${d} % · ${n} · ${q}`,
    dscErr: 'Não foi possível marcar o desconto.',
    noExp: 'Sem validade', out: 'Vendido', outDone: p => `“${p}” marcado como vendido`, undo: 'Desfazer',
    qty: (cx, un) => [cx && `${cx} cx`, un && `${un} un`].filter(Boolean).join(' · '),
    alb: 'Albarán', lot: 'Lote', fotoAria: p => `Foto de ${p}`,
    resTitle: 'Resultado da importação', resNew: n => `${n} produtos novos`, resUpd: n => `${n} atualizados`,
    resAlb: a => `Albarán ${a}`,
    pvTitle: 'Revise antes de incluir', pvHint: 'Tire o que não precisa controlar (por exemplo, carne que vende logo). O que tirar não entra na lista, mas fica no histórico do albarán.',
    pvCatAlb: 'Categoria para todo o albarán:', pvCatPick: '— Escolher —', pvCatNone: 'Sem categoria',
    pvAll: 'Todos', pvNoExp: 'Sem validade', pvOutNoExp: n => n === 1 ? 'Tirar o que não tem validade' : `Tirar os ${n} sem validade`,
    pvInNoExp: n => n === 1 ? 'Voltar a incluir o que não tem validade' : `Voltar a incluir os ${n} sem validade`,
    pvSearch: 'Buscar no albarán', pvOut: 'Tirar', pvIn: 'Incluir', pvAlready: 'Já na lista',
    pvCount: (n, m) => `${n} de ${m} serão incluídos`, pvGo: n => `Incluir na lista (${n})`, pvNone: 'Nada encontrado.',
    resOut: n => n === 1 ? '1 tirado na revisão' : `${n} tirados na revisão`,
    errLines: 'Nenhum produto foi reconhecido neste ficheiro. É um relatório da app de conferência?',
    errRead: 'Não foi possível ler o ficheiro.', errNet: 'Não foi possível guardar no servidor.',
    errDup: a => `Relatório não anexado: o albarán ${a} está duplicado.`,
    errNoAlb: 'Não foi encontrado o número do albarán no ficheiro, por isso não dá para verificar se está repetido.',
    errFoto: 'Não foi possível guardar a foto.',
    photoCam: 'Trocar com a câmera', photoGal: 'Escolher da galeria', photoDel: 'Eliminar foto',
    cancel: 'Cancelar', confirmDelPhoto: p => `Eliminar a foto de “${p}”?`,
    photoBy: (n, d) => `Foto de ${n} · ${d}`,
    soldBtn: 'Vendidos', soldTitle: 'Vendidos', soldNote: 'Os últimos 300 marcados como vendidos.',
    soldEmpty: 'Ainda não foi marcado nada como vendido.', soldBy: (n, d) => `Vendido por ${n} · ${d}`,
    soldWhen: d => `Vendido · ${d}`, restore: 'Desfazer',
    delBtn: 'Eliminar', delTitle: 'Eliminar este produto da lista?',
    delText: 'Sai da lista sem passar pelos vendidos e não dá para desfazer. Use só para enganos.',
    delDone: p => `“${p}” eliminado da lista`, delErr: 'Não foi possível eliminar.',
    sellTitle: 'Dar baixa neste produto?',
    sellText: 'Ele será marcado como vendido e sairá da lista de validades. Você poderá desfazer durante alguns segundos.',
    sellYes: 'Dar baixa',
    addAria: 'Adicionar produto', addTitle: 'Adicionar produto',
    addScanTitle: '1. Código de barras', scanBtn: 'Escanear com a câmera', scanPhotoBtn: 'Tirar foto do código',
    eanPh: 'Ou digite o código (EAN)', eanSearch: 'Buscar',
    scanHintLive: 'Aponte para o código de barras da embalagem. A leitura é automática.',
    scanHintPhoto: 'Tire uma foto do código de barras, de perto e com luz.',
    scanNoLive: 'A câmera ao vivo precisa de HTTPS. Use a foto do código.',
    scanReading: 'Lendo o código…', scanFail: 'Não foi possível ler o código. Tente outra foto ou digite.',
    scanCamErr: 'Não foi possível abrir a câmera.', scanAria: 'Escanear código de barras', scanAim: 'Aponte para o código de barras',
    eanBad: 'Código inválido. Confira os números.',
    eanKnown: e => `Código ${e} reconhecido.`,
    eanNew: e => `Código ${e} novo: escolha a que produto pertence ou crie um. Fica guardado para a próxima vez.`,
    addProdTitle: '2. Produto', prodSearchPh: 'Buscar por nome ou PLU',
    prodNone: 'Nenhum produto encontrado.', newProdHint: 'Não está na lista? Crie com o nome e o PLU da etiqueta. Se esse PLU já veio num albarán, usa-se esse produto.',
    newProdPh: 'Nome do produto novo', newProdBtn: 'Criar', newBadge: 'Novo', change: 'Trocar',
    addDataTitle: '3. Validade e quantidade', expLabel: 'Validade', lotLabel: 'Lote (opcional)',
    boxLabel: 'Caixas (opcional)', unitLabel: 'Unidades (opcional)', addBtn: 'Adicionar à lista',
    expMissing: 'Indique a validade ou marque «Sem validade».',
    added: p => `Adicionado: ${p}. Pode escanear o próximo.`,
    dupNo: (p, d) => `Não adicionado: «${p}» já está na lista com validade ${d}.`, dupNoDate: p => `Não adicionado: «${p}» já está na lista sem validade.`,
    resIgn: n => n === 1 ? '1 ignorado (já na lista com a mesma validade)' : `${n} ignorados (já na lista com a mesma validade)`,
    catAll: 'Todas', catNone: 'Sem categoria', catsTitle: 'Categorias', newCat: 'Nova categoria',
    catNamePh: 'Nome (ex. Congelados)', createCatBtn: 'Criar categoria', catLabel: 'Categoria', save: 'Guardar',
    catProducts: n => n === 1 ? '1 produto' : `${n} produtos`,
    catDelTitle: n => `Eliminar a categoria «${n}»?`,
    catDelText: k => k ? `Os ${k} produtos desta categoria vão ficar sem categoria. Nenhum produto é apagado.` : 'Não há produtos nesta categoria.',
    catSaved: 'Categoria guardada.', catCreated: n => `Categoria «${n}» criada.`,
    catErr: { nome_invalido: 'O nome tem de ter pelo menos 2 letras.', nome_em_uso: 'Já existe uma categoria com esse nome.' },
    cores: { azul: 'Azul', ambar: 'Âmbar', verde: 'Verde', vermelho: 'Vermelho', roxo: 'Roxo', cinza: 'Cinza' },
    classTitle: 'Classificar produtos', classBanner: n => n === 1 ? '1 produto sem categoria' : `${n} produtos sem categoria`,
    classBtn: 'Classificar', classLeft: n => n === 1 ? 'Falta 1 produto para classificar. Um toque na categoria e passa ao próximo.' : `Faltam ${n} produtos para classificar. Um toque na categoria e passa ao próximo.`,
    classDone: 'Todos os produtos da lista têm categoria.', backList: 'Voltar à lista',
    classAll: n => `Pôr os ${n} que faltam em:`, classAllConfirm: (n, c) => `Pôr os ${n} produtos que faltam em «${c}»?`,
    classImport: n => n === 1 ? 'Classificar 1 produto sem categoria' : `Classificar ${n} produtos sem categoria`,
    pickCat: 'Escolher categoria',
    prodsBtn: 'Produtos', prodsTitle: 'Produtos', catalogSearchPh: 'Buscar por nome, PLU ou EAN',
    cfAll: 'Todos', cfNoPhoto: 'Sem foto', cfNoEan: 'Sem EAN', cfNoCat: 'Sem categoria', cfManual: 'Criados à mão',
    cTotal: (n, mostr) => (n === 1 ? '1 produto' : `${n} produtos`) + (mostr < n ? ` · mostrando ${mostr}, busque para afinar` : ''),
    cEntradas: n => n === 1 ? '1 entrada' : `${n} entradas`, cUltima: d => `última ${d}`,
    cManual: 'Sem PLU', cEdit: 'Editar', cEans: 'Códigos EAN', cNoEans: 'Nenhum EAN vinculado ainda.',
    cAddEanPh: 'Escaneie ou digite um EAN', cAddEan: 'Vincular', cEanAdded: 'EAN vinculado.',
    cEanOther: p => `Esse EAN já é de «${p}». Passar para este produto?`, cEanMove: 'Passar para este',
    cUnlink: e => `Desvincular o EAN ${e}?`, cUnlinkYes: 'Desvincular',
    offFound: 'Foto encontrada no Open Food Facts', offUse: 'Vai ser guardada com o produto.', offSkip: 'Não usar',
    offUseBtn: 'Usar esta foto', offNameHint: n => `Sugestão do Open Food Facts: ${n}`,
    offBtn: 'Buscar foto no Open Food Facts', offOk: 'Foto do Open Food Facts guardada.', offNone: 'O Open Food Facts não tem foto deste produto.',
    offDown: 'O Open Food Facts não responde. Tente mais tarde.',
    offBulk: n => `Buscar fotos no Open Food Facts (${n} com EAN sem foto)`, offBulkRun: (f, n) => `Buscando… ${f} encontradas`,
    offBulkDone: (f, n) => `Open Food Facts: ${f} fotos novas de ${n} produtos buscados.`,
    cDel: 'Eliminar produto', cDelTitle: 'Eliminar este produto da base?',
    cDelText: (n, manual) => [n ? (n === 1 ? 'Também sai da lista 1 item.' : `Também saem da lista ${n} itens.`) : '',
      'A foto e os EAN são apagados. O histórico de vendidos fica.',
      manual ? '' : 'Se este PLU voltar num albarán, é registado de novo, sem foto nem EAN.'].filter(Boolean).join(' '),
    cDeleted: p => `«${p}» eliminado da base.`,
    cFuseTitle: 'Vincular ao PLU do albarán', cFuseHint: 'Este produto foi criado à mão e não tem PLU. Digite o PLU (está na etiqueta e no albarán): a foto, os EAN, a categoria e os lotes passam para esse PLU, e os próximos albaranes já os trazem.',
    cFusePh: 'PLU', cFuseBtn: 'Vincular', cFuseConfirm: p => `Passar este produto para o PLU ${p}?`,
    cFuseText: 'A foto, os EAN, a categoria e os lotes passam para esse PLU. Se esse PLU já tiver foto, fica a dele.',
    cFused: (p, n) => `Vinculado ao PLU ${p} (${n}).`,
    cErr: { ean_invalido: 'EAN inválido.', plu_invalido: 'PLU inválido.', nao_manual: 'Só dá para vincular produtos criados à mão.' },
    newPluPh: 'PLU da etiqueta (opcional)', newPluBad: 'PLU inválido: use só números e letras.', newNameReq: 'Digite o nome do produto (esse PLU ainda não existe).', catReq: 'Categoria (obrigatória)', catChoose: '— Escolha a categoria —',
    catMissing: 'Escolha a categoria do produto.',
    addedBy: n => `Adicionado por ${n}`,
    prodPhotoCam: 'Tirar foto', prodPhotoGal: 'Galeria', prodPhotoAria: 'Foto do produto',
    prodPhotoNoteNew: 'A foto é guardada ao adicionar o produto à lista.',
    prodPhotoNoteSwap: 'A foto nova substitui a atual ao adicionar à lista.',
    addedNoPhoto: p => `Adicionado: ${p}, mas não foi possível guardar a foto. Pode pôr pela lista.`,
    addErr: { ean_invalido: 'Código inválido.', sem_produto: 'Escolha ou crie um produto.',
              data_invalida: 'A data não é válida.', produto_desconhecido: 'Esse produto já não existe.',
              sem_categoria: 'Escolha a categoria do produto.' },
  }
};

const CHAVE_IDIOMA = 'validades-idioma';
function idiomaInicial() {
  try { const s = localStorage.getItem(CHAVE_IDIOMA); if (I18N[s]) return s; } catch (e) {}
  for (const l of navigator.languages || [navigator.language || '']) {
    const p = String(l).toLowerCase().slice(0, 2);
    if (p === 'pt') return 'pt';
    if (p === 'es') return 'es';
  }
  return 'es';
}
let idioma = idiomaInicial();
const T = () => I18N[idioma];

/* ───────────────────────── 3. Estado e API ─────────────────────────────── */

let lotes = [], relatorios = [], utilizadores = [], vendidos = [], categorias = [], eu = null;
let aba = (() => { try { return localStorage.getItem('validades-aba') || 'todas'; } catch (e) { return 'todas'; } })();   // eu = {id, nome, papel}
const eAdmin = () => eu?.papel === 'admin';
let ecra = 'lista', filtro = 'todos', busca = '', desfazer = null, relogio = null, pluFoto = null;

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Pedido à API. Devolve null quando o servidor não responde. */
async function api(url, op = {}) {
  try {
    const r = await fetch(url, { credentials: 'same-origin', ...op });
    if (r.status === 401) { mostrarLogin(); return null; }
    if (r.status === 403) { comAviso(T().forbidden); return null; }
    if (!r.ok) throw new Error('http_' + r.status);
    semAviso();
    return r.headers.get('content-type')?.includes('json') ? await r.json() : true;
  } catch (e) {
    comAviso();
    return null;
  }
}
const comAviso = (m = T().offline) => { $('avisoMsg').textContent = m; $('aviso').classList.remove('hide'); };
const semAviso = () => $('aviso').classList.add('hide');
$('retentar').onclick = () => carregarTudo();

/* ───────────────────────── 4. Autenticação ─────────────────────────────── */

function mostrarLogin() {
  $('entrar').classList.remove('hide');
  $('lista').classList.add('hide');
  $('importar').classList.add('hide');
  $('utilizadores').classList.add('hide');
  $('vendidos').classList.add('hide');
  $('novo').classList.add('hide');
  $('classificar').classList.add('hide');
  $('produtos').classList.add('hide');
  $('catSheet').classList.add('hide'); $('dataDlg').classList.add('hide');
  $('mais').classList.add('hide');
  pararLeitor(); fecharScan();
  $('users').classList.add('hide');
  setTimeout(() => ($('utilizador').value ? $('senha') : $('utilizador')).focus(), 50);
}

$('formLogin').onsubmit = async e => {
  e.preventDefault();
  const msg = $('loginMsg');
  msg.textContent = '';
  let r;
  try {
    r = await fetch('api/login', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ utilizador: $('utilizador').value, senha: $('senha').value }) });
  } catch (err) { msg.textContent = T().offline; return; }
  if (r.status === 429) { msg.textContent = T().loginLock((await r.json().catch(() => ({}))).minutos || 15); return; }
  if (!r.ok) { msg.textContent = T().loginErr; $('senha').select(); return; }
  $('senha').value = '';
  eu = (await r.json()).utilizador;
  pintarPerfil();
  $('entrar').classList.add('hide');
  await carregarTudo();
  mostrar('lista');
};

$('sair').onclick = async () => {
  await fetch('api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  lotes = []; relatorios = []; utilizadores = []; vendidos = []; eu = null;
  mostrarLogin();
};

/* ───────────────────────── 5. Carregar ─────────────────────────────────── */

async function carregarTudo() {
  const a = await api('api/lotes');
  if (a) {
    lotes = a.lotes;
    lotes.forEach(l => { if (l.foto_v) versaoFoto[l.plu] = l.foto_v; });
  }
  const b = await api('api/relatorios');
  if (b) relatorios = b.relatorios;
  const c = await api('api/categorias');
  if (c) categorias = c.categorias;
  if (aba !== 'todas' && aba !== 'sem' && !categorias.some(x => String(x.id) === String(aba))) aba = 'todas';
  redesenhar();
}

/* ───────────────────────── 6. Filtro e pesquisa ────────────────────────── */

/** Os lotes da aba escolhida (Todas, uma categoria, ou Sem categoria). */
function lotesDaAba() {
  if (aba === 'todas') return lotes;
  if (aba === 'sem') return lotes.filter(l => l.categoria_id == null);
  return lotes.filter(l => String(l.categoria_id) === String(aba));
}
const catDe = id => categorias.find(c => c.id === id);

function visiveis() {
  const t = termos();
  return lotesDaAba().filter(i => {
    if (filtro !== 'todos' && grupo(i) !== filtro) return false;
    if (!t.length) return true;
    const eans = (i.eans || []).map(e => `${e} ${e.replace(/^0+/, '')}`).join(' ');
    const alvo = norm(`${i.produto} ${i.plu || ''} ${i.lote || ''} ${i.albaran || ''} ${eans} ${i.comentario || ''}`);
    return t.every(x => alvo.includes(x));
  });
}

/* ───────────────────────── 7. Ecrãs ────────────────────────────────────── */

function aplicarIdioma() {
  const t = T();
  document.documentElement.lang = t.locale;
  document.title = t.appTitle;
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t[e.dataset.i18n]; });
  document.querySelectorAll('[data-i18n-html]').forEach(e => { e.innerHTML = t[e.dataset.i18nHtml]; });
  document.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t[e.dataset.i18nPh]; });
  document.querySelectorAll('[data-i18n-aria]').forEach(e => { e.setAttribute('aria-label', t[e.dataset.i18nAria]); });
  $('lang').value = idioma;
}

function mostrar(nome) {
  if ((nome === 'importar' || nome === 'vendidos') && !eAdmin()) nome = 'lista';
  if (ecra === 'novo' && nome !== 'novo') pararLeitor();
  fecharScan();
  ecra = nome;
  for (const e of ['lista', 'importar', 'utilizadores', 'vendidos', 'novo', 'classificar', 'produtos']) $(e).classList.toggle('hide', nome !== e);
  $('mais').classList.toggle('hide', nome !== 'lista' || !eu);
  $('mais').classList.add('alto');
  $('back').classList.toggle('hide', nome === 'lista');
  $('users').classList.toggle('hide', !eu || nome === 'utilizadores');
  $('fab').classList.remove('hide');               // Produtos é para todos; Vendidos e Importar só admin
  $('verVendidos').classList.toggle('hide', !eAdmin());
  $('imp').classList.toggle('hide', !eAdmin());
  $('title').textContent = { lista: T().appTitle, importar: T().importTitle, utilizadores: T().accountTitle, vendidos: T().soldTitle, novo: T().addTitle, classificar: T().classTitle, produtos: T().prodsTitle }[nome];
  redesenhar();
  if (nome === 'vendidos') carregarVendidos();
  if (nome === 'produtos') carregarCatalogo();
  if (nome === 'novo') { iniciarNovo(); focarEan(); }
  if (nome === 'utilizadores') { msgUser(''); msgUser('', false, 'senhaMsg'); if (eAdmin()) carregarUtilizadores(); }
  window.scrollTo(0, 0);
}
function redesenhar() {
  ({ lista: desenhar, importar: desenharFontes, utilizadores: desenharUtilizadores, vendidos: desenharVendidos, novo: desenharNovo, classificar: desenharClassificar, produtos: desenharCatalogo })[ecra]();
}

$('back').onclick = () => mostrar('lista');
$('imp').onclick = () => mostrar('importar');
$('users').onclick = () => mostrar('utilizadores');
$('verVendidos').onclick = () => mostrar('vendidos');
$('verProdutos').onclick = () => mostrar('produtos');
$('mais').onclick = () => mostrar('novo');
$('pick').onclick = () => $('file').click();
$('file').onchange = e => { if (e.target.files.length) importar([...e.target.files]); };
$('lang').onchange = () => {
  idioma = I18N[$('lang').value] ? $('lang').value : 'es';
  try { localStorage.setItem(CHAVE_IDIOMA, idioma); } catch (e) {}
  aplicarIdioma(); mostrar(ecra);
};

const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { if (e.dataTransfer.files.length) importar([...e.dataTransfer.files]); });

document.querySelectorAll('.tiles button').forEach(b => b.onclick = () => {
  filtro = filtro === b.dataset.f ? 'todos' : b.dataset.f; desenhar();
});
$('q').oninput = () => { busca = $('q').value; $('qx').classList.toggle('hide', !busca); desenhar(); };
$('q').onkeydown = e => { if (e.key === 'Enter') $('q').blur(); };
$('qScan').onclick = () => escanearPara(cod => {
  $('q').value = busca = cod; $('qx').classList.remove('hide'); filtro = 'todos'; desenhar();
});
$('qx').onclick = () => { busca = ''; $('q').value = ''; $('qx').classList.add('hide'); desenhar(); $('q').focus(); };

const CAM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2L8 5h8l1.5 2h2A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="3.4"/></svg>';

function desenhar() {
  const t = T();
  desenharAbas();
  const base = lotesDaAba();
  const conta = g => base.filter(i => grupo(i) === g).length;
  $('tV').textContent = conta('vencidos');
  $('tH').textContent = conta('hoje');
  $('tS').textContent = conta('sem7');
  $('tT').textContent = base.length;
  document.querySelectorAll('.tiles button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === filtro)));

  const itens = visiveis();
  if (!itens.length) {
    $('rows').innerHTML = `<div class="empty">${
      !lotes.length ? t.vazio : !base.length ? esc(t.semFiltro) : busca.trim() ? esc(t.semResultado(busca.trim())) : esc(t.semFiltro)}</div>`;
    return;
  }

  let html = '', atual = null;
  for (const it of itens) {
    const g = grupo(it);
    if (g !== atual) {
      atual = g;
      html += `<div class="grouphead g-${g}">${esc(t.gTit[g])} <span>${itens.filter(x => grupo(x) === g).length}</span></div>`;
    }
    const n = dias(it), qt = t.qty(it.cajas, it.unidades);
    const fundo = it.foto ? ` style="background-image:url(${urlFoto(it.plu)})"` : '';
    html += `<article class="it ${g}${it.desconto ? ` d${it.desconto}` : ''}" data-id="${it.id}">
      ${it.plu ? `<button class="foto${it.foto ? ' tem' : ''}"${fundo} data-plu="${esc(it.plu)}"
            aria-label="${esc(t.fotoAria(it.produto))}">${CAM}</button>` : ''}
      <div class="mid">
        <h3>${realce(it.produto)}</h3>
        <div class="meta">${[pluVisivel(it.plu) && `${pluVisivel(it.plu)[0]} ${realce(pluVisivel(it.plu)[1])}`,
          it.lote && `${esc(t.lot)} ${realce(it.lote)}`,
          it.albaran ? `${esc(t.alb)} ${realce(it.albaran)}` : it.incluido_por && esc(t.addedBy(it.incluido_por))
        ].filter(Boolean).join(' · ')}</div>
        ${n == null ? '' : `<div class="when">${esc(t.quando(n))}</div>`}
        ${it.caducidad_mudada ? `<div class="antes">${esc(t.dateWas(it.caducidad_original || t.noExp,
          it.caducidad_por || '', quandoCurto(it.caducidad_em)))}</div>` : ''}
        ${it.desconto ? `<div class="antes">${esc(t.dscBy(it.desconto, it.desconto_por || '', quandoCurto(it.desconto_em)))}</div>` : ''}
        ${it.comentario ? `<button class="coment" aria-label="${esc(t.noteEdit)}">${realce(it.comentario)}<small>${
          esc(t.noteBy(it.comentario_por || '', quandoCurto(it.comentario_em)))}</small></button>` : ''}
        <div class="acoesIt">
          <button class="out">${esc(t.out)}</button>
          <span class="dscs">${[25, 50].map(d => `<button class="dsc dsc${d}" data-d="${d}" aria-pressed="${it.desconto === d}"
            aria-label="${esc(t.dscAria(d))}">${d}%</button>`).join('')}</span>
          ${it.plu ? botaoCategoria(it) : ''}
          ${it.comentario ? '' : `<button class="notaBtn">${BALAO}${esc(t.noteBtn)}</button>`}
          ${eAdmin() ? `<button class="delBtn">${esc(t.delBtn)}</button>` : ''}
        </div>
      </div>
      <div class="right">
        <button class="date" aria-label="${esc(t.dateEdit)}">${it.caducidad ? esc(it.caducidad) : esc(t.noExp)}${LAPIS}</button>
        ${qt ? `<div class="qty">${esc(qt)}</div>` : ''}
      </div>
    </article>`;
  }
  $('rows').innerHTML = html;
  $('rows').querySelectorAll('.it').forEach(el => {
    el.querySelector('.cat')?.addEventListener('click', ev => {
      const it = lotes.find(x => x.id === +el.dataset.id);
      if (it) escolherCategoria(it, ev.currentTarget);
    });
    const nota = ev => { const it = lotes.find(x => x.id === +el.dataset.id); if (it) abrirNota(it, ev.currentTarget); };
    el.querySelector('.coment')?.addEventListener('click', nota);
    el.querySelectorAll('.dsc').forEach(b => b.onclick = () => {
      const it = lotes.find(x => x.id === +el.dataset.id);
      if (it) descontar(it, +b.dataset.d);
    });
    el.querySelector('.date').onclick = ev => { const it = lotes.find(x => x.id === +el.dataset.id); if (it) abrirData(it, ev.currentTarget); };
    el.querySelector('.notaBtn')?.addEventListener('click', nota);
    el.querySelector('.out').onclick = async ev => {
      const it = lotes.find(x => x.id === +el.dataset.id);
      if (it && await confirmarBaixa(it, ev.currentTarget)) vender(it.id);
    };
    el.querySelector('.delBtn')?.addEventListener('click', async ev => {
      const it = lotes.find(x => x.id === +el.dataset.id);
      if (it && await confirmar({ titulo: t.delTitle, texto: t.delText, sim: t.delBtn, produto: it.produto,
        detalhe: [it.caducidad || t.noExp, it.lote && `${t.lot} ${it.lote}`, it.albaran && `${t.alb} ${it.albaran}`].filter(Boolean).join(' · ')
      }, ev.currentTarget)) eliminar(it);
    });
    el.querySelector('.foto')?.addEventListener('click', ev => {
      pluFoto = ev.currentTarget.dataset.plu;
      const it = lotes.find(x => x.id === +el.dataset.id);
      if (it?.foto) abrirFoto(it); else $('camara').click();   // sem foto: câmera direto
    });
  });
}

/* ───────────────────────── 8. Vendido / desfazer ───────────────────────── */

async function vender(id) {
  const i = lotes.findIndex(x => x.id === id);
  if (i < 0) return;
  const [it] = lotes.splice(i, 1);                       // tira já, para não esperar pela rede
  desenhar();
  const r = await api(`api/lotes/${id}/vendido`, { method: 'POST' });
  if (!r) { lotes.splice(i, 0, it); desenhar(); return; }
  desfazer = { it, i };
  $('toastMsg').textContent = T().outDone(it.produto);
  $('undo').classList.remove('hide');
  $('toast').classList.remove('hide');
  clearTimeout(relogio);
  relogio = setTimeout(() => { $('toast').classList.add('hide'); desfazer = null; }, 6000);
}

async function eliminar(it) {
  if (!await api(`api/lotes/${it.id}`, { method: 'DELETE' })) return;
  lotes = lotes.filter(x => x !== it);
  desenhar();
  desfazer = null;                                       // não há desfazer: o aviso só confirma
  $('toastMsg').textContent = T().delDone(it.produto);
  $('undo').classList.add('hide');
  $('toast').classList.remove('hide');
  clearTimeout(relogio);
  relogio = setTimeout(() => { $('toast').classList.add('hide'); $('undo').classList.remove('hide'); }, 4000);
}

$('undo').onclick = async () => {
  if (!desfazer) return;
  const { it, i } = desfazer;
  desfazer = null; clearTimeout(relogio);
  $('toast').classList.add('hide');
  if (await api(`api/lotes/${it.id}/repor`, { method: 'POST' })) { lotes.splice(i, 0, it); desenhar(); }
};

/** Janela de confirmação antes de dar baixa. Resolve true/false. */
function confirmarBaixa(it, origem) {
  const t = T();
  return confirmar({ titulo: t.sellTitle, texto: t.sellText, sim: t.sellYes, produto: it.produto,
    detalhe: [pluVisivel(it.plu)?.join(' '), it.lote && `${t.lot} ${it.lote}`,
              it.caducidad || t.noExp].filter(Boolean).join(' · ') }, origem);
}

/** Janela de confirmação genérica. Resolve true/false. */
function confirmar({ titulo, texto, sim, produto, detalhe }, origem) {
  $('cfTitulo').textContent = titulo;
  $('cfTexto').textContent = texto;
  $('cfProduto').textContent = produto;
  $('cfDetalhe').textContent = detalhe || '';
  $('cfSim').textContent = sim;
  $('confirma').classList.remove('hide');
  $('cfSim').focus();
  return new Promise(resolve => {
    const fim = sim => {
      $('confirma').classList.add('hide');
      $('cfSim').onclick = $('cfNao').onclick = $('confirma').onclick = null;
      document.removeEventListener('keydown', tecla);
      origem?.focus();
      resolve(sim);
    };
    const tecla = e => { if (e.key === 'Escape') fim(false); };
    $('cfSim').onclick = () => fim(true);
    $('cfNao').onclick = () => fim(false);
    $('confirma').onclick = e => { if (e.target === $('confirma')) fim(false); };
    document.addEventListener('keydown', tecla);
  });
}

/* ───────────────────────── 8f. Comentários ───────────────────────────── */
/* Uma nota por item, só para controlo interno: não muda a validade, a
   ordem nem a regra de repetidos. Qualquer utilizador escreve, troca ou apaga;
   fica quem escreveu e quando. */

const BALAO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
const quandoCurto = iso => iso ? new Date(iso).toLocaleString(T().locale, { dateStyle: 'short', timeStyle: 'short' }) : '';

function abrirNota(it, origem) {
  const t = T();
  $('ntProduto').textContent = it.produto;
  $('ntDetalhe').textContent = [it.caducidad || t.noExp, it.lote && `${t.lot} ${it.lote}`].filter(Boolean).join(' · ');
  $('ntTexto').value = it.comentario || '';
  $('ntQuem').textContent = it.comentario ? t.noteBy(it.comentario_por || '', quandoCurto(it.comentario_em)) : '';
  $('ntApagar').classList.toggle('hide', !it.comentario);
  const conta = () => { $('ntConta').textContent = `${$('ntTexto').value.length}/500`; };
  $('ntTexto').oninput = conta; conta();
  $('nota').classList.remove('hide');
  setTimeout(() => $('ntTexto').focus(), 30);
  const fim = () => {
    $('nota').classList.add('hide');
    $('ntSim').onclick = $('ntNao').onclick = $('ntApagar').onclick = $('nota').onclick = null;
    document.removeEventListener('keydown', tecla);
    origem?.isConnected ? origem.focus() : null;
  };
  const gravar = async texto => {
    $('ntSim').disabled = $('ntApagar').disabled = true;
    const r = await api(`api/lotes/${it.id}/comentario`, json('PUT', { texto }));
    $('ntSim').disabled = $('ntApagar').disabled = false;
    if (!r) return $('ntQuem').textContent = t.noteErr;
    Object.assign(it, { comentario: r.lote.comentario, comentario_por: r.lote.comentario_por, comentario_em: r.lote.comentario_em });
    fim(); desenhar();
  };
  const tecla = e => { if (e.key === 'Escape') fim(); };
  $('ntSim').onclick = () => gravar($('ntTexto').value.trim());
  $('ntApagar').onclick = () => gravar('');
  $('ntNao').onclick = fim;
  $('nota').onclick = e => { if (e.target === $('nota')) fim(); };
  document.addEventListener('keydown', tecla);
}

/* ───────────────────────── 8h. Desconto 25 % / 50 % ───────────────────── */
/* Marca no cartão que o produto está com desconto: 25 % fica rosa, 50 %
   vermelho. Tocar de novo no mesmo tira. Só visual: não muda regras. */

async function descontar(it, d) {
  const antes = { desconto: it.desconto, desconto_por: it.desconto_por, desconto_em: it.desconto_em };
  const novo = it.desconto === d ? null : d;
  Object.assign(it, { desconto: novo, desconto_por: novo && eu?.nome, desconto_em: novo && new Date().toISOString() });
  desenhar();                                          // muda já a cor, sem esperar pela rede
  const r = await api(`api/lotes/${it.id}/desconto`, json('PUT', { desconto: novo }));
  if (r?.lote) Object.assign(it, { desconto: r.lote.desconto, desconto_por: r.lote.desconto_por, desconto_em: r.lote.desconto_em });
  else { Object.assign(it, antes); comAviso(T().dscErr); }
  desenhar();
}

/* ───────────────────────── 8g. Mudar a validade ───────────────────────── */
/* Qualquer utilizador corrige a data de um item da lista. O servidor guarda
   a original, quem e quando (aparece no card, pequeno e cinza); voltar à
   original apaga esse registo. Mesmo produto + mesma data não se repete. */

const LAPIS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';

function abrirData(it, origem) {
  const t = T();
  const iso = d => d ? d.split('/').reverse().join('-') : '';
  $('dtProduto').textContent = it.produto;
  $('dtDetalhe').textContent = [it.lote && `${t.lot} ${it.lote}`, it.albaran && `${t.alb} ${it.albaran}`].filter(Boolean).join(' · ');
  $('dtData').value = iso(it.caducidad);
  $('dtSem').checked = !it.caducidad; $('dtData').disabled = !it.caducidad;
  $('dtMsg').textContent = '';
  const orig = it.caducidad_mudada ? (it.caducidad_original || null) : undefined;
  $('dtOrig').classList.toggle('hide', orig === undefined);
  $('dtOrig').textContent = orig === undefined ? '' : t.dateOrig(orig || t.noExp);
  $('dtSem').onchange = () => { $('dtData').disabled = $('dtSem').checked; if ($('dtSem').checked) $('dtData').value = ''; };
  $('dataDlg').classList.remove('hide');
  setTimeout(() => ($('dtSem').checked ? $('dtSim') : $('dtData')).focus(), 30);
  const fim = () => {
    $('dataDlg').classList.add('hide');
    $('dtSim').onclick = $('dtNao').onclick = $('dtOrig').onclick = $('dataDlg').onclick = null;
    document.removeEventListener('keydown', tecla);
    origem?.isConnected ? origem.focus() : null;
  };
  const gravar = async caducidad => {
    $('dtSim').disabled = $('dtOrig').disabled = true;
    const r = await pedidoUser(`api/lotes/${it.id}/caducidad`, json('PUT', { caducidad }));
    $('dtSim').disabled = $('dtOrig').disabled = false;
    if (r.erro === 'ja_existe') return $('dtMsg').textContent = t.dateDup(caducidad);
    if (r.erro || !r.lote) return $('dtMsg').textContent = t.dateErr;
    fim();
    const l = await api('api/lotes');                  // a ordem da lista muda com a data
    if (l) lotes = l.lotes; else Object.assign(it, r.lote);
    desenhar();
  };
  const tecla = e => { if (e.key === 'Escape') fim(); };
  $('dtSim').onclick = () => {
    const v = $('dtData').value;
    if (!v && !$('dtSem').checked) { $('dtMsg').textContent = t.expMissing; return $('dtData').focus(); }
    gravar(v ? v.split('-').reverse().join('/') : null);
  };
  $('dtOrig').onclick = () => gravar(orig);
  $('dtNao').onclick = fim;
  $('dataDlg').onclick = e => { if (e.target === $('dataDlg')) fim(); };
  document.addEventListener('keydown', tecla);
}

/* ───────────────────────── 8e. Base de produtos ───────────────────────── */
/* Todos os produtos que já entraram (cada PLU de um albarán regista-se
   sozinho), com foto, EAN e categoria. Aqui completa-se o que falta. */

let catalogo = { produtos: [], contagem: {}, total: 0 }, cfiltro = 'todos', cbusca = '', cAberto = null, relogioCat = null;

async function carregarCatalogo() {
  const r = await api(`api/catalogo?f=${cfiltro}&q=${encodeURIComponent(cbusca)}`);
  if (!r) return;
  catalogo = r;
  r.produtos.forEach(p => { if (p.foto_v) versaoFoto[p.plu] = p.foto_v; });
  if (ecra === 'produtos') desenharCatalogo();
}
$('cqScan').onclick = () => escanearPara(cod => {
  $('cq').value = cbusca = cod; cAberto = null; carregarCatalogo();
});
let offEmCurso = false;
$('cOff').onclick = async () => {
  const t = T();
  offEmCurso = true; $('cOff').classList.add('hide');
  let feitos = 0, achadas = 0;
  try {
    for (let i = 0; i < 50; i++) {                       // 20 por pedido; até 1000 de cada vez
      $('cresumo').textContent = t.offBulkRun(achadas, feitos);
      const r = await api('api/fotos-off', { method: 'POST' });
      if (!r) break;
      feitos += r.feitos; achadas += r.encontrados;
      if (!r.restantes || !r.feitos) break;
    }
  } finally {
    offEmCurso = false;
    await carregarCatalogo();
    const l = await api('api/lotes'); if (l) lotes = l.lotes;
    $('cresumo').textContent = t.offBulkDone(achadas, feitos);
  }
};
$('cq').oninput = () => {
  cbusca = $('cq').value.trim();
  clearTimeout(relogioCat); relogioCat = setTimeout(carregarCatalogo, 250);
};

function desenharCatalogo() {
  const t = T(), c = catalogo.contagem || {};
  const filtros = [['todos', t.cfAll], ['sem_foto', t.cfNoPhoto], ['sem_ean', t.cfNoEan], ['sem_cat', t.cfNoCat], ['manuais', t.cfManual]];
  $('cfiltros').innerHTML = filtros.filter(([k]) => k === 'todos' || c[k])
    .map(([k, n]) => `<button data-f="${k}" aria-pressed="${cfiltro === k}">${esc(n)} <small>${c[k] ?? 0}</small></button>`).join('');
  $('cfiltros').querySelectorAll('button').forEach(b => b.onclick = () => { cfiltro = b.dataset.f; cAberto = null; carregarCatalogo(); });
  $('cresumo').textContent = t.cTotal(catalogo.total, catalogo.produtos.length);
  const nOff = catalogo.contagem?.off ?? 0;
  $('cOff').classList.toggle('hide', !eAdmin() || !nOff || offEmCurso);
  if (!offEmCurso) $('cOff').textContent = t.offBulk(nOff);
  const data = iso => iso ? new Date(iso).toLocaleDateString(t.locale) : '';
  $('clista').innerHTML = catalogo.produtos.map(p => {
    const pv = pluVisivel(p.plu), cat = catDe(p.categoria_id);
    const fundo = p.foto ? ` style="background-image:url(${urlFoto(p.plu)})"` : '';
    const meta = [pv && pv[0] === 'PLU' ? `PLU ${esc(pv[1])}` : '', p.eans.length && `EAN ${p.eans.map(esc).join(', ')}`,
                  t.cEntradas(p.entradas), p.ultima && t.cUltima(data(p.ultima))].filter(Boolean).join(' · ');
    return `<div class="cprod" data-plu="${esc(p.plu)}"><div class="cab">
        <button class="foto${p.foto ? ' tem' : ''}"${fundo} data-plu="${esc(p.plu)}" aria-label="${esc(t.fotoAria(p.nome))}">${CAM}</button>
        <div class="mid">
          <h3>${esc(p.nome)}${p.manual ? `<span class="manual">${esc(t.cManual)}</span>` : ''}</h3>
          <div class="meta">${meta}</div>
          <div class="acoesIt">
            ${cat ? `<button class="cat c-${cat.cor}"><span class="ponto"></span>${esc(cat.nome)}</button>`
                  : `<button class="cat sem">+ ${esc(t.catLabel)}</button>`}
            <button class="abrir" aria-expanded="${cAberto === p.plu}">${esc(t.cEdit)}</button>
          </div>
        </div></div>
        ${cAberto === p.plu ? detalheProduto(p) : ''}
      </div>`;
  }).join('') || `<div class="empty">${esc(t.prodNone)}</div>`;

  $('clista').querySelectorAll('.cprod').forEach(el => {
    const p = catalogo.produtos.find(x => x.plu === el.dataset.plu);
    el.querySelector('.foto').onclick = () => {
      pluFoto = p.plu;
      if (p.foto) abrirFoto({ plu: p.plu, produto: p.nome, foto: true, foto_por: p.foto_por });
      else $('camara').click();
    };
    el.querySelector('.cat').onclick = ev => escolherCategoria(
      { plu: p.plu, produto: p.nome, get categoria_id() { return p.categoria_id; }, set categoria_id(v) { p.categoria_id = v; } },
      ev.currentTarget);
    el.querySelector('.abrir').onclick = () => { cAberto = cAberto === p.plu ? null : p.plu; desenharCatalogo(); };
    if (cAberto === p.plu) ligarDetalhe(el, p);
  });
}

function detalheProduto(p) {
  const t = T();
  return `<div class="det">
    <b style="font-size:13px">${esc(t.cEans)}</b>
    <div class="eans">${p.eans.length ? p.eans.map(e => `<span>${esc(e)}${eAdmin() ? `<button data-ean="${esc(e)}" aria-label="${esc(t.cUnlink(e))}">✕</button>` : ''}</span>`).join('')
                                      : `<small>${esc(t.cNoEans)}</small>`}</div>
    <div class="linha"><input class="novoEan" inputmode="numeric" maxlength="14" autocomplete="off" placeholder="${esc(t.cAddEanPh)}">
      <button class="btn sec escEan" aria-label="${esc(t.scanAria)}" style="padding:9px 10px">${BARRAS}</button>
      <button class="btn sec ligar">${esc(t.cAddEan)}</button></div>
    ${p.manual ? `<b style="font-size:13px;margin-top:4px">${esc(t.cFuseTitle)}</b><small>${esc(t.cFuseHint)}</small>
      <div class="linha"><input class="paraPlu" inputmode="numeric" maxlength="32" autocomplete="off" placeholder="${esc(t.cFusePh)}">
        <button class="btn fundir">${esc(t.cFuseBtn)}</button></div>` : ''}
    ${!p.foto && p.eans.length ? `<button class="btn sec offFoto" style="justify-self:start">${esc(t.offBtn)}</button>` : ''}
    <div class="msg"></div>
    ${eAdmin() ? `<button class="btn sec apagarProd" style="color:var(--bad);justify-self:start;margin-top:4px">${esc(t.cDel)}</button>` : ''}
  </div>`;
}

function ligarDetalhe(el, p) {
  const t = T(), msg = (x, bom) => { const m = el.querySelector('.msg'); m.textContent = x; m.className = 'msg ' + (bom ? 'ok' : 'bad'); };
  const inp = el.querySelector('.novoEan');
  setTimeout(() => inp.focus(), 30);                 // pronto para o leitor do PDA
  const ligar = async forcar => {
    const ean = inp.value.replace(/\D/g, '');
    if (!eanValido(ean)) return msg(t.eanBad);
    const r = await pedidoUser(`api/produtos/${encodeURIComponent(p.plu)}/ean`, json('POST', { ean, forcar }));
    if (r.erro === 'ean_de_outro') {
      if (await confirmar({ titulo: t.cEanOther(r.produto), texto: '', sim: t.cEanMove, produto: p.nome, detalhe: `EAN ${ean}` })) return ligar(true);
      return;
    }
    if (r.erro) return msg(t.cErr[r.erro] || t.uErr.outro);
    await carregarCatalogo();
  };
  el.querySelector('.ligar').onclick = () => ligar(false);
  el.querySelector('.escEan').onclick = () => escanearPara(cod => { inp.value = cod; ligar(false); });
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ligar(false); } };
  el.querySelectorAll('.eans button').forEach(b => b.onclick = async () => {
    const ean = b.dataset.ean;
    if (!await confirmar({ titulo: t.cUnlink(ean), texto: '', sim: t.cUnlinkYes, produto: p.nome, detalhe: `EAN ${ean}` })) return;
    if (await api(`api/eans/${ean}`, { method: 'DELETE' })) carregarCatalogo();
  });
  el.querySelector('.offFoto')?.addEventListener('click', async ev => {
    ev.currentTarget.disabled = true;
    const r = await fotoDoOff(p.plu);
    if (r !== 'ok') { ev.currentTarget.disabled = false; return msg(r === 'nenhuma' ? t.offNone : t.offDown); }
    lotes.forEach(l => { if (l.plu === p.plu) { l.foto = true; l.foto_por = 'Open Food Facts'; } });
    await carregarCatalogo();                            // redesenha: a mensagem vai para o cartão novo
    const m = $('clista').querySelector(`.cprod[data-plu="${CSS.escape(p.plu)}"] .msg`);
    if (m) { m.textContent = t.offOk; m.className = 'msg ok'; }
  });
  el.querySelector('.apagarProd')?.addEventListener('click', async ev => {
    const pv = pluVisivel(p.plu);
    if (!await confirmar({ titulo: t.cDelTitle, texto: t.cDelText(p.na_lista, p.manual), sim: t.cDel, produto: p.nome,
        detalhe: [pv && pv[0] === 'PLU' && pv.join(' '), p.eans.length && `EAN ${p.eans.join(', ')}`].filter(Boolean).join(' · ') }, ev.currentTarget)) return;
    const r = await api(`api/produtos/${encodeURIComponent(p.plu)}`, { method: 'DELETE' });
    if (!r) return msg(t.delErr);
    cAberto = null;
    const l = await api('api/lotes'); if (l) lotes = l.lotes;
    await carregarCatalogo();
    $('cresumo').textContent = t.cDeleted(p.nome);
  });
  el.querySelector('.fundir')?.addEventListener('click', async ev => {
    const para = el.querySelector('.paraPlu').value.trim();
    if (!para) return el.querySelector('.paraPlu').focus();
    if (!await confirmar({ titulo: t.cFuseConfirm(para), texto: t.cFuseText, sim: t.cFuseBtn, produto: p.nome,
                           detalhe: [p.eans.length && `EAN ${p.eans.join(', ')}`, t.cEntradas(p.entradas)].filter(Boolean).join(' · ') }, ev.currentTarget)) return;
    const r = await pedidoUser(`api/produtos/${encodeURIComponent(p.plu)}/fundir`, json('POST', { para }));
    if (r.erro) return msg(t.cErr[r.erro] || t.uErr.outro);
    cAberto = r.plu;
    const l = await api('api/lotes'); if (l) lotes = l.lotes;
    await carregarCatalogo();
  });
}

/* ───────────────────────── 8d. Categorias ──────────────────────────────── */
/* A categoria é do produto (PLU), não do lote: classificar um muda todos os
   lotes desse produto, e os albaranes seguintes já chegam separados. */

const CORES = ['azul', 'ambar', 'verde', 'vermelho', 'roxo', 'cinza'];

function desenharAbas() {
  const t = T();
  const n = id => lotes.filter(l => l.categoria_id === id).length;
  const sem = lotes.filter(l => l.categoria_id == null).length;
  if (aba === 'sem' && !sem) aba = 'todas';
  const abas = [['todas', t.catAll, lotes.length, '']]
    .concat(categorias.map(c => [String(c.id), c.nome, n(c.id), `c-${c.cor}`]))
    .concat(sem ? [['sem', t.catNone, sem, 'sem']] : []);
  $('cats').innerHTML = abas.map(([id, nome, k, cls]) =>
    `<button role="tab" class="${cls}" data-aba="${id}" aria-selected="${String(aba) === id}">${
      cls && cls !== 'sem' ? '<span class="ponto"></span>' : ''}${esc(nome)} <small>${k}</small></button>`).join('');
  $('cats').querySelectorAll('button').forEach(b => b.onclick = () => {
    aba = b.dataset.aba;
    try { localStorage.setItem('validades-aba', aba); } catch (e) {}
    desenhar();
  });
  // aviso para classificar o que falta (na aba Todas e na Sem categoria)
  const falta = porClassificar().length;
  const av = $('classAviso');
  av.classList.toggle('hide', !falta || (aba !== 'todas' && aba !== 'sem'));
  av.innerHTML = falta ? `<span>${esc(t.classBanner(falta))}</span><button>${esc(t.classBtn)}</button>` : '';
  av.querySelector('button')?.addEventListener('click', () => mostrar('classificar'));
}

function botaoCategoria(it) {
  const c = catDe(it.categoria_id);
  return c ? `<button class="cat c-${c.cor}" aria-label="${esc(T().pickCat)}"><span class="ponto"></span>${esc(c.nome)}</button>`
           : `<button class="cat sem">+ ${esc(T().catLabel)}</button>`;
}

/** Os produtos (um por PLU) dos lotes da lista que ainda não têm categoria. */
function porClassificar() {
  const vistos = new Map();
  for (const l of lotes) if (l.plu && l.categoria_id == null && !vistos.has(l.plu)) vistos.set(l.plu, l);
  return [...vistos.values()];
}

/** Grava a categoria de um ou vários PLU e atualiza a lista local. */
async function classificar(plus, id) {
  const r = plus.length === 1
    ? await api(`api/produtos/${encodeURIComponent(plus[0])}/categoria`, { method: 'PUT',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ categoria_id: id }) })
    : await api('api/categorias/classificar', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plus, categoria_id: id }) });
  if (!r) return false;
  const conj = new Set(plus);
  lotes.forEach(l => { if (conj.has(l.plu)) l.categoria_id = id; });
  return true;
}

/* janela para escolher a categoria de um produto (a partir do cartão) */
function escolherCategoria(it, origem) {
  const t = T();
  $('catSheetNome').textContent = it.produto;
  const opcs = categorias.map(c => [c.id, c.nome, `c-${c.cor}`]).concat([[null, t.catNone, '']]);
  $('catOpcs').innerHTML = opcs.map(([id, nome, cls], i) =>
    `<button class="opc ${cls}" data-i="${i}" aria-current="${it.categoria_id === id}">${
      cls ? '<span class="ponto"></span>' : ''}${esc(nome)}</button>`).join('');
  const fechar = () => { $('catSheet').classList.add('hide'); origem?.focus(); };
  $('catOpcs').querySelectorAll('.opc').forEach(b => b.onclick = async () => {
    const id = opcs[+b.dataset.i][0];
    fechar();
    if (id !== it.categoria_id && await classificar([it.plu], id)) { it.categoria_id = id; redesenhar(); }
  });
  $('catFechar').onclick = fechar;
  $('catSheet').onclick = e => { if (e.target === $('catSheet')) fechar(); };
  $('catSheet').classList.remove('hide');
  $('catOpcs').querySelector('[aria-current=true]')?.focus();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('catSheet').classList.contains('hide')) $('catFechar').click();
});

/* tela "Clasificar": um toque por produto */
function desenharClassificar() {
  const t = T(), falta = porClassificar();
  $('clTopo').textContent = falta.length ? t.classLeft(falta.length) : '';
  if (!falta.length) {
    $('clLista').innerHTML = `<div class="empty">${esc(t.classDone)}</div>
      <button class="btn full" id="clVoltar">${esc(t.backList)}</button>`;
    $('clVoltar').onclick = () => mostrar('lista');
    return;
  }
  const botoes = categorias.map(c => `<button class="c-${c.cor}" data-c="${c.id}"><span class="ponto"></span>${esc(c.nome)}</button>`).join('');
  $('clLista').innerHTML = falta.map(l => {
    const pv = pluVisivel(l.plu);
    return `<div class="clp" data-plu="${esc(l.plu)}"><div class="cab">
        ${l.foto ? `<span class="foto tem" style="background-image:url(${urlFoto(l.plu)})"></span>` : ''}
        <div><b>${esc(l.produto)}</b><small>${pv ? esc(pv.join(' ')) : ''}</small></div></div>
        <div class="opcs">${botoes}</div></div>`;
  }).join('') + (falta.length > 1 && categorias.length ? `<div class="todos"><p>${esc(t.classAll(falta.length))}</p><div>${botoes}</div></div>` : '');
  $('clLista').querySelectorAll('.clp').forEach(el => el.querySelectorAll('button').forEach(b => b.onclick = async () => {
    b.disabled = true;
    if (await classificar([el.dataset.plu], +b.dataset.c)) desenharClassificar(); else b.disabled = false;
  }));
  $('clLista').querySelector('.todos')?.querySelectorAll('button').forEach(b => b.onclick = async ev => {
    const c = catDe(+b.dataset.c);
    if (!await confirmar({ titulo: t.classAllConfirm(falta.length, c.nome), texto: '', sim: t.save,
                           produto: c.nome, detalhe: t.catProducts(falta.length) }, ev.currentTarget)) return;
    if (await classificar(falta.map(l => l.plu), c.id)) desenharClassificar();
  });
}

/* gestão (administrador), dentro da Conta */
const opcoesCor = sel => CORES.map(c => `<option value="${c}"${c === sel ? ' selected' : ''}>● ${esc(T().cores[c])}</option>`).join('');

function desenharCategoriasAdmin() {
  const t = T();
  $('ncCor').innerHTML = opcoesCor(CORES.find(c => !categorias.some(x => x.cor === c)) || 'cinza');
  $('listaCats').innerHTML = categorias.map(c => {
    const k = new Set(lotes.filter(l => l.categoria_id === c.id).map(l => l.plu)).size;
    return `<div class="catRow c-${c.cor}" data-id="${c.id}">
      <span class="ponto"></span>
      <input value="${esc(c.nome)}" maxlength="40" aria-label="${esc(t.catLabel)}">
      <select class="corSel">${opcoesCor(c.cor)}</select>
      <button class="sv">${esc(t.save)}</button>
      <button class="del">${esc(t.del)}</button>
      <small>${esc(t.catProducts(k))}</small></div>`;
  }).join('');
  $('listaCats').querySelectorAll('.catRow').forEach(el => {
    const c = catDe(+el.dataset.id);
    el.querySelector('.corSel').onchange = e => { el.className = `catRow c-${e.target.value}`; };
    el.querySelector('.sv').onclick = async () => {
      const r = await pedidoUser(`api/categorias/${c.id}`,
        json('PATCH', { nome: el.querySelector('input').value, cor: el.querySelector('.corSel').value }));
      if (r.erro) return msgUser(t.catErr[r.erro] || t.uErr.outro, false, 'catMsg');
      msgUser(t.catSaved, true, 'catMsg');
      await recarregarCategorias();
    };
    el.querySelector('.del').onclick = async ev => {
      const prods = new Set(lotes.filter(l => l.categoria_id === c.id).map(l => l.plu)).size;
      if (!await confirmar({ titulo: t.catDelTitle(c.nome), texto: t.catDelText(prods), sim: t.del,
                             produto: c.nome, detalhe: t.catProducts(prods) }, ev.currentTarget)) return;
      const r = await pedidoUser(`api/categorias/${c.id}`, { method: 'DELETE' });
      if (r.erro) return msgUser(t.uErr.outro, false, 'catMsg');
      lotes.forEach(l => { if (l.categoria_id === c.id) l.categoria_id = null; });
      if (String(aba) === String(c.id)) aba = 'todas';
      msgUser('', true, 'catMsg');
      await recarregarCategorias();
    };
  });
}
async function recarregarCategorias() {
  const c = await api('api/categorias');
  if (c) categorias = c.categorias;
  if (ecra === 'utilizadores') desenharCategoriasAdmin();
}
$('formCat').onsubmit = async e => {
  e.preventDefault();
  const t = T(), nome = $('ncNome').value.trim();
  const r = await pedidoUser('api/categorias', json('POST', { nome, cor: $('ncCor').value }));
  if (r.erro) return msgUser(t.catErr[r.erro] || t.uErr.outro, false, 'catMsg');
  $('ncNome').value = '';
  msgUser(t.catCreated(r.categoria.nome), true, 'catMsg');
  await recarregarCategorias();
};

/* ───────────────────────── 8c. Adicionar produto (botão +) ────────────── */
/* Três passos: código de barras -> produto -> validade. O código é opcional.
   Os relatórios não trazem EAN: a primeira leitura de um código pede o
   produto, e o servidor guarda a ligação para as próximas. */

/** Como mostrar o plu: 'E'+dígitos é um EAN, 'M'+... é interno (não se mostra). */
function pluVisivel(plu) {
  if (!plu) return null;
  if (/^E\d{8,14}$/.test(plu)) return ['EAN', plu.slice(1)];
  if (/^M[0-9a-f]+$/.test(plu)) return null;
  return ['PLU', plu];
}

/** Dígito de controlo de EAN-8, UPC-A, EAN-13 e GTIN-14. */
function eanValido(e) {
  if (!/^(\d{8}|\d{12,14})$/.test(e)) return false;
  const d = [...e].map(Number), c = d.pop();
  const s = d.reverse().reduce((a, x, i) => a + x * (i % 2 ? 1 : 3), 0);
  return (10 - s % 10) % 10 === c;
}

let novo = { ean: null, produto: null, foto: null };   // produto: {plu, nome, foto, foto_v} ou {novo: true, nome}
                                                       // foto: Blob já reduzido, enviado depois de gravar
let fluxo = null, laco = null, leitor = null;

const msgNovo = (id, texto, bom) => { const m = $(id); m.textContent = texto || ''; m.className = 'umsg ' + (bom ? 'ok' : 'bad'); };
const podeAoVivo = () => !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia);

function iniciarNovo() {
  definirFotoNova(null);
  novo = { ean: null, produto: null, foto: null, off: null, usarOff: true };
  $('eanManual').value = ''; $('procuraQ').value = ''; $('nomeNovo').value = ''; $('pluNovo').value = '';
  $('procuraRes').innerHTML = '';
  limparDados();
  msgNovo('eanMsg', ''); msgNovo('novoMsg', ''); msgNovo('criarMsg', '');
  desenharNovo();
}
function limparDados() {
  $('novoCad').value = ''; $('semCad').checked = false; $('novoCad').disabled = false;
  $('novoLote').value = ''; $('novoCx').value = ''; $('novoUn').value = '';
}

function desenharNovo() {
  const t = T(), vivo = podeAoVivo();
  $('escanear').classList.toggle('hide', !vivo);
  $('fotoCodigo').classList.toggle('sec', vivo);           // sem câmera ao vivo a foto passa a ser o botão principal
  $('scanDica').textContent = vivo ? t.scanHintLive : `${t.scanNoLive} ${t.scanHintPhoto}`;
  const p = novo.produto;
  $('prodEscolhido').classList.toggle('hide', !p);
  $('procura').classList.toggle('hide', !!p);
  $('passoDados').classList.toggle('hide', !p);
  // categoria obrigatória: em vez de "Sem categoria" há um marcador que obriga a escolher
  $('novoCat').innerHTML = `<option value="" disabled>${esc(t.catChoose)}</option>` +
    categorias.map(c => `<option value="${c.id}">${esc(c.nome)}</option>`).join('');
  if (p) {
    // pré-escolhe a categoria que o produto já tem, só quando o produto muda
    if (novo.catPara !== p) { novo.catPara = p; novo.cat = p.categoria_id ?? ''; }
    $('novoCat').value = String(novo.cat ?? '');
    const pv = p.novo ? null : pluVisivel(p.plu);
    const sub = p.novo ? [t.newBadge, p.plu_novo && `PLU ${p.plu_novo}`, novo.ean && `EAN ${novo.ean}`].filter(Boolean).join(' · ')
                       : (pv ? pv.join(' ') : '');
    // a foto escolhida agora (ainda por enviar) tem prioridade sobre a que o produto já tem;
    // sem nenhuma, a do Open Food Facts (se houver e não for recusada)
    const off = !urlFotoNova && !p.foto && novo.off?.imagem && novo.off.ean === novo.ean ? novo.off.imagem : null;
    const img = urlFotoNova || (p.foto ? urlFoto(p.plu) : (off && novo.usarOff ? off : ''));
    $('prodEscolhido').innerHTML = `<div class="prod">
        <button type="button" class="fotoProd${img ? ' tem' : ''}"${img ? ` style="background-image:url(${img})"` : ''}
          aria-label="${esc(t.prodPhotoAria)}">${CAM}</button>
        <div class="mid"><b>${esc(p.nome)}</b><small>${esc(sub)}</small></div>
        <button type="button" class="trocar">${esc(t.change)}</button></div>
      <div class="acoesFoto">
        <button type="button" class="btn sec" id="nfCam">${esc(t.prodPhotoCam)}</button>
        <button type="button" class="btn sec" id="nfGal">${esc(t.prodPhotoGal)}</button>
      </div>
      ${novo.foto ? `<small class="notaFoto">${esc(p.foto ? t.prodPhotoNoteSwap : t.prodPhotoNoteNew)}</small>` : ''}
      ${off ? `<small class="notaFoto">${novo.usarOff
          ? `${esc(t.offFound)}. ${esc(t.offUse)} <button type="button" class="linkBtn" id="offNao">${esc(t.offSkip)}</button>`
          : `<button type="button" class="linkBtn" id="offSim">${esc(t.offUseBtn)}</button> · Open Food Facts`}</small>` : ''}`;
    $('offNao')?.addEventListener('click', () => { novo.usarOff = false; desenharNovo(); });
    $('offSim')?.addEventListener('click', () => { novo.usarOff = true; desenharNovo(); });
    $('prodEscolhido').querySelector('.trocar').onclick = () => {
      novo.produto = null; definirFotoNova(null); desenharNovo(); $('procuraQ').focus();
    };
    $('prodEscolhido').querySelector('.fotoProd').onclick = () => $('novoFotoCam').click();
    $('nfCam').onclick = () => $('novoFotoCam').click();
    $('nfGal').onclick = () => $('novoFotoGal').click();
  }
}

/* ── foto do produto, escolhida durante a inclusão ── */

let urlFotoNova = null;                                  // pré-visualização local da foto por enviar
function definirFotoNova(blob) {
  if (urlFotoNova) URL.revokeObjectURL(urlFotoNova);
  novo.foto = blob;
  urlFotoNova = blob ? URL.createObjectURL(blob) : null;
}
$('novoFotoCam').onchange = $('novoFotoGal').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !novo.produto) return;
  let blob;
  try { blob = await reduzir(f); } catch (err) { blob = f; }
  definirFotoNova(blob);
  desenharNovo();
};

/* ── Open Food Facts: nome e foto sugeridos pelo EAN ── */

async function consultarOffNovo(ean) {
  const r = await fetch(`api/off/${ean}`, { credentials: 'same-origin' }).then(x => x.ok ? x.json() : null).catch(() => null);
  if (novo.ean !== ean || !r?.produto) return;           // entretanto leu-se outro código
  novo.off = { ean, ...r.produto };
  // produto novo: sugere o nome (só se o campo ainda estiver vazio)
  const sug = [r.produto.nome, r.produto.marca, r.produto.quantidade].filter(Boolean).join(' ');
  if (!novo.produto && sug && !$('nomeNovo').value.trim()) {
    $('nomeNovo').value = sug.slice(0, 120);
    msgNovo('criarMsg', T().offNameHint(sug), true);
  }
  desenharNovo();
}

/** Pede ao servidor a foto do Open Food Facts para o produto: 'ok' | 'nenhuma' | 'erro'. */
async function fotoDoOff(plu, ean) {
  const r = await pedidoUser(`api/produtos/${encodeURIComponent(plu)}/foto-off`, json('POST', ean ? { ean } : {}));
  if (r.ok) { versaoFoto[plu] = r.foto_v; return 'ok'; }
  return r.erro === 'sem_foto_off' || r.erro === 'sem_ean' ? 'nenhuma' : 'erro';
}

/** Envia a foto do produto. Devolve true se ficou guardada. */
async function enviarFotoProduto(plu, blob) {
  const r = await api(`api/produtos/${encodeURIComponent(plu)}/foto`,
    { method: 'PUT', headers: { 'Content-Type': blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg' }, body: blob });
  if (r) versaoFoto[plu] = Date.now();
  return !!r;
}

/* ── leitura do código ── */

const FORMATOS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
let zxingCarregado = null;
function carregarZXing() {
  return zxingCarregado ||= new Promise((ok, falha) => {
    const s = document.createElement('script');
    s.src = 'vendor/zxing.min.js'; s.onload = ok; s.onerror = falha;
    document.head.appendChild(s);
  });
}

/** Devolve {detectar(fonte) -> texto|null}. Usa o leitor do navegador quando
    existe (Chrome no Android); senão a ZXing, que corre em qualquer um. */
async function obterLeitor() {
  if (leitor) return leitor;
  if ('BarcodeDetector' in window) {
    try {
      const sup = await BarcodeDetector.getSupportedFormats();
      const f = FORMATOS.filter(x => sup.includes(x));
      if (f.length) {
        const det = new BarcodeDetector({ formats: f });
        return leitor = { detectar: async fonte => (await det.detect(fonte))[0]?.rawValue || null };
      }
    } catch (e) {}
  }
  await carregarZXing();
  const Z = window.ZXing, dicas = new Map();
  dicas.set(Z.DecodeHintType.POSSIBLE_FORMATS,
    [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
  dicas.set(Z.DecodeHintType.TRY_HARDER, true);
  const r = new Z.MultiFormatReader(); r.setHints(dicas);
  const tela = document.createElement('canvas'), cx = tela.getContext('2d', { willReadFrequently: true });
  const tentar = (fonte, w, h, rodar) => {
    tela.width = rodar ? h : w; tela.height = rodar ? w : h;
    cx.save();
    if (rodar) { cx.translate(h, 0); cx.rotate(Math.PI / 2); }
    cx.drawImage(fonte, 0, 0, w, h);
    cx.restore();
    const px = cx.getImageData(0, 0, tela.width, tela.height).data;
    const lum = new Uint8ClampedArray(tela.width * tela.height);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    try {
      const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, tela.width, tela.height)));
      return r.decode(bmp).getText();
    } catch (e) { return null; } finally { r.reset(); }
  };
  return leitor = {
    detectar: async (fonte, rodarTambem) => {
      const W = fonte.videoWidth || fonte.width, H = fonte.videoHeight || fonte.height;
      const k = Math.min(1, 1600 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
      return tentar(fonte, w, h, false) || (rodarTambem ? tentar(fonte, w, h, true) : null);
    }
  };
}

async function abrirLeitor() {
  msgNovo('eanMsg', '');
  try {
    fluxo = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) { return msgNovo('eanMsg', T().scanCamErr); }
  const v = $('video');
  v.srcObject = fluxo;
  $('leitor').classList.remove('hide'); $('escanear').classList.add('hide');
  await v.play().catch(() => {});
  const det = await obterLeitor().catch(() => null);
  if (!det) { pararLeitor(); return msgNovo('eanMsg', T().scanFail); }
  let ocupado = false;
  laco = setInterval(async () => {
    if (ocupado || !fluxo || v.readyState < 2) return;
    ocupado = true;
    const cod = await det.detectar(v).catch(() => null);
    ocupado = false;
    if (cod && fluxo) { navigator.vibrate?.(80); pararLeitor(); usarCodigo(cod); }
  }, 300);
}

function pararLeitor() {
  clearInterval(laco); laco = null;
  fluxo?.getTracks().forEach(t => t.stop()); fluxo = null;
  const v = $('video'); if (v) v.srcObject = null;
  $('leitor')?.classList.add('hide');
  if (ecra === 'novo') $('escanear').classList.toggle('hide', !podeAoVivo());
}

/* Leitor para as barras de pesquisa: abre por cima de qualquer ecrã, lê um
   código e entrega-o a quem pediu. Sem câmera ao vivo (http, navegador
   antigo) abre logo a câmera de fotos. */
let scanCb = null, scanFluxo = null, scanLaco = null;
const BARRAS = '<svg viewBox="0 0 24 24" aria-hidden="true" style="width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;vertical-align:middle"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M17 8v8"/></svg>';
const scanAviso = (txt, mau) => { $('scanMsg').textContent = txt; $('scanMsg').className = mau ? 'bad' : ''; };

async function escanearPara(cb) {
  scanCb = cb;
  if (!podeAoVivo()) return $('scanFile').click();
  $('scanSheet').classList.remove('hide', 'semVideo');
  scanAviso(T().scanAim);
  try {
    scanFluxo = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) { $('scanSheet').classList.add('semVideo'); return scanAviso(T().scanCamErr, true); }
  if (!scanCb) return fecharScan();                  // fechado enquanto pedia a câmera
  const v = $('scanVideo');
  v.srcObject = scanFluxo;
  await v.play().catch(() => {});
  const det = await obterLeitor().catch(() => null);
  if (!det) { pararScanVideo(); $('scanSheet').classList.add('semVideo'); return scanAviso(T().scanFail, true); }
  let ocupado = false;
  scanLaco = setInterval(async () => {
    if (ocupado || !scanFluxo || v.readyState < 2) return;
    ocupado = true;
    const cod = await det.detectar(v).catch(() => null);
    ocupado = false;
    if (cod && scanFluxo) { navigator.vibrate?.(80); entregarScan(cod); }
  }, 300);
}
function pararScanVideo() {
  clearInterval(scanLaco); scanLaco = null;
  scanFluxo?.getTracks().forEach(t => t.stop()); scanFluxo = null;
  const v = $('scanVideo'); if (v) v.srcObject = null;
}
function fecharScan() {
  pararScanVideo(); scanCb = null;
  $('scanSheet')?.classList.add('hide');
}
function entregarScan(cod) {
  const cb = scanCb;
  fecharScan();
  cb?.(String(cod).replace(/\D/g, '') || String(cod));
}
$('scanFechar').onclick = fecharScan;
$('scanFoto').onclick = () => { pararScanVideo(); $('scanFile').click(); };
$('scanFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) { if (!scanFluxo) fecharScan(); return; }
  $('scanSheet').classList.remove('hide'); $('scanSheet').classList.add('semVideo');
  scanAviso(T().scanReading);
  let cod = null;
  try {
    const det = await obterLeitor();
    const img = await createImageBitmap(f, { imageOrientation: 'from-image' });
    cod = await det.detectar(img, true);
    img.close?.();
  } catch (err) {}
  if (cod) entregarScan(cod); else scanAviso(T().scanFail, true);
};
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('scanSheet').classList.contains('hide')) fecharScan(); });

$('escanear').onclick = abrirLeitor;
$('pararLeitor').onclick = pararLeitor;
$('fotoCodigo').onclick = () => $('codigoFoto').click();
$('codigoFoto').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  msgNovo('eanMsg', T().scanReading, true);
  let cod = null;
  try {
    const det = await obterLeitor();
    const img = await createImageBitmap(f, { imageOrientation: 'from-image' });
    cod = await det.detectar(img, true);
    img.close?.();
  } catch (err) {}
  if (!cod) return msgNovo('eanMsg', T().scanFail);
  usarCodigo(cod);
};
/* Leitor de PDA (botão lateral): escreve o código no campo com foco, como um
   teclado, quase sempre seguido de Enter. Por isso o campo fica com o foco ao
   abrir e depois de cada inclusão; se o leitor não mandar Enter, um código
   completo e válido dispara a procura sozinho; e se o foco tiver saído do
   campo (alguém tocou noutro sítio), os dígitos são apanhados e levados para
   lá. */
const focarEan = () => setTimeout(() => { if (ecra === 'novo') { $('eanManual').focus(); $('eanManual').select(); } }, 60);
let ultimoEan = { v: '', t: 0 }, relogioEan = null;
function dispararEan() {
  clearTimeout(relogioEan);
  const v = $('eanManual').value.replace(/\D/g, '');
  if (v === ultimoEan.v && Date.now() - ultimoEan.t < 1500) return;   // Enter logo a seguir à deteção
  ultimoEan = { v, t: Date.now() };
  usarCodigo(v, true);
}
$('eanOk').onclick = dispararEan;
$('eanManual').onkeydown = e => { if (e.key === 'Enter' || e.key === 'Tab') { if (e.key === 'Enter') e.preventDefault(); dispararEan(); } };
$('eanManual').oninput = () => {
  clearTimeout(relogioEan);
  const v = $('eanManual').value.replace(/\D/g, '');
  if (eanValido(v)) relogioEan = setTimeout(() => { if ($('eanManual').value.replace(/\D/g, '') === v) dispararEan(); }, 180);
};
document.addEventListener('keydown', e => {
  if (ecra !== 'novo' || e.ctrlKey || e.altKey || e.metaKey || !/^\d$/.test(e.key)) return;
  const a = document.activeElement;
  if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;          // está a escrever noutro campo
  if (!$('confirma').classList.contains('hide') || !$('catSheet').classList.contains('hide')) return;
  e.preventDefault();
  $('eanManual').value = e.key;                                           // começa um código novo
  $('eanManual').focus();
});

/** Um código lido ou digitado: pergunta ao servidor se já o conhece. */
async function usarCodigo(cod, digitado) {
  const t = T();
  cod = String(cod).replace(/\D/g, '');
  // a câmera já valida o dígito de controlo; o que é digitado à mão confere-se aqui
  if (!/^\d{8,14}$/.test(cod) || (digitado && !eanValido(cod))) return msgNovo('eanMsg', t.eanBad);
  $('eanManual').value = cod;
  // código diferente = outro produto: não aproveitar a data, lote ou foto do anterior
  if (cod !== novo.ean) { limparDados(); definirFotoNova(null); novo.off = null; novo.usarOff = true; }
  novo.ean = cod;
  consultarOffNovo(cod);                                // em paralelo: nome e foto sugeridos
  const r = await api(`api/ean/${cod}`);
  if (!r) return;
  if (r.produto) {
    novo.produto = r.produto;
    msgNovo('eanMsg', t.eanKnown(cod), true);
    desenharNovo();
    $('novoCad').focus();
  } else {
    novo.produto = null;
    msgNovo('eanMsg', t.eanNew(cod), true);
    desenharNovo();
    $('procuraQ').focus();
  }
}

/* ── escolher ou criar o produto ── */

let relogioProcura = null;
$('procuraQ').oninput = () => {
  clearTimeout(relogioProcura);
  relogioProcura = setTimeout(procurarProdutos, 250);
};
async function procurarProdutos() {
  const q = $('procuraQ').value.trim(), el = $('procuraRes');
  if (q.length < 2) { el.innerHTML = ''; return; }
  const r = await api(`api/produtos?q=${encodeURIComponent(q)}`);
  if (!r || q !== $('procuraQ').value.trim()) return;
  if (!r.produtos.length) { el.innerHTML = `<div class="dica">${esc(T().prodNone)}</div>`; return; }
  el.innerHTML = r.produtos.map((p, i) => {
    const pv = pluVisivel(p.plu);
    return `<button type="button" class="prod" data-i="${i}">
      ${p.foto ? `<span class="foto tem" style="background-image:url(${urlFoto(p.plu)})"></span>` : ''}
      <span class="mid"><b>${esc(p.nome)}</b><small>${pv ? esc(pv.join(' ')) : ''}</small></span></button>`;
  }).join('');
  el.querySelectorAll('.prod').forEach(b => b.onclick = () => {
    novo.produto = r.produtos[+b.dataset.i];
    desenharNovo(); $('novoCad').focus();
  });
}
$('criarNovo').onclick = async () => {
  const t = T(), nome = $('nomeNovo').value.trim(), plu = $('pluNovo').value.trim();
  msgNovo('criarMsg', '');
  if (plu) {
    // os códigos internos (E…/M…) não são PLU de albarán
    if (!/^[0-9A-Za-z._-]{1,32}$/.test(plu) || /^E\d{8,14}$/.test(plu) || /^M[0-9a-f]+$/.test(plu))
      return msgNovo('criarMsg', t.newPluBad), $('pluNovo').focus();
    // esse PLU já veio num albarán? então é esse produto, com a foto e a categoria dele
    const r = await api(`api/produtos?q=${encodeURIComponent(plu)}`);
    const ja = r?.produtos.find(p => p.plu === plu);
    if (ja) { novo.produto = ja; desenharNovo(); $('novoCad').focus(); return; }
  }
  if (nome.length < 2) { if (plu) msgNovo('criarMsg', t.newNameReq); return $('nomeNovo').focus(); }
  novo.produto = { novo: true, nome, plu_novo: plu || null };
  desenharNovo(); $('novoCad').focus();
};
$('nomeNovo').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('pluNovo').focus(); } };
$('pluNovo').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('criarNovo').click(); } };

/* ── validade e gravar ── */

$('novoCat').onchange = () => { novo.cat = $('novoCat').value; };
$('semCad').onchange = () => { $('novoCad').disabled = $('semCad').checked; if ($('semCad').checked) $('novoCad').value = ''; };

$('passoDados').onsubmit = async e => {
  e.preventDefault();
  const t = T(), p = novo.produto;
  if (!p) return;
  const iso = $('novoCad').value;                       // AAAA-MM-DD do input de data
  if (!iso && !$('semCad').checked) { msgNovo('novoMsg', t.expMissing); return $('novoCad').focus(); }
  if (categorias.length && !$('novoCat').value) { msgNovo('novoMsg', t.catMissing); return $('novoCat').focus(); }
  const corpo = {
    ean: novo.ean, caducidad: iso ? iso.split('-').reverse().join('/') : null,
    lote: $('novoLote').value, cajas: $('novoCx').value, unidades: $('novoUn').value,
    categoria_id: $('novoCat').value ? +$('novoCat').value : null,
    ...(p.novo ? { nome: p.nome, plu_novo: p.plu_novo } : { plu: p.plu })
  };
  const r = await pedidoUser('api/lotes/manual', json('POST', corpo));
  if (r.erro === 'ja_existe') {
    // a regra da lista: mesmo produto e mesma validade não entra duas vezes
    const nome = r.produto || p.nome;
    msgNovo('novoMsg', r.caducidad ? t.dupNo(nome, r.caducidad) : t.dupNoDate(nome));
    return $('novoCad').focus();
  }
  if (r.erro) return msgNovo('novoMsg', t.addErr[r.erro] || t.errNet);
  // só agora o produto novo existe no servidor e tem plu: a foto vai a seguir
  const usarOff = !novo.foto && !p.foto && novo.usarOff && novo.off?.imagem && novo.off.ean === novo.ean;
  const fotoOk = novo.foto ? await enviarFotoProduto(r.lote.plu, novo.foto)
    : usarOff ? await fotoDoOff(r.lote.plu, novo.ean).then(x => x === 'ok') : true;
  iniciarNovo();
  const l = await api('api/lotes');                    // a lista vem ordenada pela validade
  if (l) lotes = l.lotes;
  msgNovo('novoMsg', fotoOk ? t.added(r.lote.produto) : t.addedNoPhoto(r.lote.produto), fotoOk);
  focarEan();                                          // pronto para o próximo, com o leitor do PDA
  window.scrollTo(0, 0);
};

/* ───────────────────────── 8b. Vendidos ───────────────────────────────── */
/* Os últimos 300, com quem os marcou. Desfazer daqui serve para enganos
   que só se notam depois de passar o aviso de 6 segundos. */

async function carregarVendidos() {
  const r = await api('api/lotes?vendidos=1');
  if (r) { vendidos = r.lotes; if (ecra === 'vendidos') desenharVendidos(); }
}

function desenharVendidos() {
  const t = T(), el = $('listaVend');
  $('vendNota').textContent = t.soldNote;
  if (!vendidos.length) { el.innerHTML = `<div class="empty">${esc(t.soldEmpty)}</div>`; return; }
  const quando = iso => new Date(iso).toLocaleString(t.locale, { dateStyle: 'short', timeStyle: 'short' });
  el.innerHTML = vendidos.map(it => `<article class="vend" data-id="${it.id}">
      <div class="mid">
        <h3>${esc(it.produto)}</h3>
        <div class="meta">${[pluVisivel(it.plu) && esc(pluVisivel(it.plu).join(' ')), it.lote && esc(t.lot) + ' ' + esc(it.lote),
          it.caducidad && esc(it.caducidad)].filter(Boolean).join(' · ')}</div>
        <div class="quem">${esc(it.vendido_por ? t.soldBy(it.vendido_por, quando(it.vendido_em)) : t.soldWhen(quando(it.vendido_em)))}</div>
        ${it.comentario ? `<div class="coment">“${esc(it.comentario)}” — ${esc(it.comentario_por || '')}</div>` : ''}
      </div>
      <button>${esc(t.restore)}</button>
    </article>`).join('');
  el.querySelectorAll('.vend').forEach(a => a.querySelector('button').onclick = async ev => {
    const it = vendidos.find(x => x.id === +a.dataset.id);
    ev.currentTarget.disabled = true;
    if (!await api(`api/lotes/${it.id}/repor`, { method: 'POST' })) { ev.currentTarget.disabled = false; return; }
    vendidos = vendidos.filter(x => x !== it);
    desenharVendidos();
    const l = await api('api/lotes');
    if (l) lotes = l.lotes;
  });
}

/* ───────────────────────── 9. Fotos ────────────────────────────────────── */

/** Reduz no telemóvel antes de enviar: uma foto de telemóvel tem 3-5 MB. */
async function reduzir(ficheiro, max = 1000, qual = 0.75) {
  const bmp = await createImageBitmap(ficheiro, { imageOrientation: 'from-image' });
  const e = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * e); c.height = Math.round(bmp.height * e);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise(r => c.toBlob(r, 'image/jpeg', qual));
}

/* Com foto, o toque abre esta janela: ver em grande, trocar ou eliminar. */
function abrirFoto(it) {
  $('fotoNome').textContent = it.produto;
  $('fotoGrande').src = urlFoto(it.plu);
  $('fotoGrande').alt = T().fotoAria(it.produto);
  const v = versaoFoto[it.plu];
  $('fotoQuem').textContent = it.foto_por && v
    ? T().photoBy(it.foto_por, new Date(v).toLocaleDateString(T().locale)) : '';
  $('fotoSheet').classList.remove('hide');
  $('fotoCam').focus();
}
const fecharFoto = () => { $('fotoSheet').classList.add('hide'); $('fotoGrande').removeAttribute('src'); };
let versaoFoto = {};                                     // plu -> marca, para o navegador não mostrar a antiga
const urlFoto = plu => `api/produtos/${encodeURIComponent(plu)}/foto${versaoFoto[plu] ? '?v=' + versaoFoto[plu] : ''}`;

$('fotoCam').onclick = () => { fecharFoto(); $('camara').click(); };
$('fotoGal').onclick = () => { fecharFoto(); $('galeria').click(); };
$('fotoFechar').onclick = () => { fecharFoto(); pluFoto = null; };
$('fotoSheet').onclick = e => { if (e.target === $('fotoSheet')) $('fotoFechar').click(); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('fotoSheet').classList.contains('hide')) $('fotoFechar').click();
});
$('fotoDel').onclick = async () => {
  const plu = pluFoto, nome = $('fotoNome').textContent;
  if (!plu || !confirm(T().confirmDelPhoto(nome))) return;
  fecharFoto(); pluFoto = null;
  if (!await api(`api/produtos/${encodeURIComponent(plu)}/foto`, { method: 'DELETE' })) return;
  lotes.forEach(l => { if (l.plu === plu) l.foto = false; });
  delete versaoFoto[plu];
  document.querySelectorAll(`.foto[data-plu="${CSS.escape(plu)}"]`).forEach(b => {
    b.style.backgroundImage = ''; b.classList.remove('tem');
  });
  if (ecra === 'produtos') carregarCatalogo();
};

$('camara').onchange = $('galeria').onchange = async e => {
  const f = e.target.files[0], plu = pluFoto;
  e.target.value = ''; pluFoto = null;
  if (!f || !plu) return;
  let blob;
  try { blob = await reduzir(f); } catch (err) { blob = f; }
  const r = await api(`api/produtos/${encodeURIComponent(plu)}/foto`,
    { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  if (!r) return;
  versaoFoto[plu] = Date.now();
  const url = urlFoto(plu);
  lotes.forEach(l => { if (l.plu === plu) { l.foto = true; l.foto_por = eu?.nome; } });
  document.querySelectorAll(`.foto[data-plu="${CSS.escape(plu)}"]`).forEach(b => {
    b.style.backgroundImage = `url(${url})`; b.classList.add('tem');
  });
  if (ecra === 'produtos') carregarCatalogo();
};

/* ───────────────────────── 10. Importar ────────────────────────────────── */

/* Importar em dois passos: ler os ficheiros e mostrar tudo para rever
   (tirar o que não precisa de controlo, como carne que se vende logo), e
   só depois gravar. O que se tira fica no histórico do albarán. */
let previa = null;          // [{ nome, lido, fora: Set de índices }] à espera de confirmação
let pvBusca = '', pvFiltro = 'todos';            // 'todos' | 'semcad'

async function importar(ficheiros) {
  const t = T(), err = $('err'), res = $('res');
  err.classList.add('hide'); res.classList.add('hide'); fecharPrevia();
  $('pick').disabled = true; $('pick').textContent = t.reading;
  const erros = [], lidos = [];
  try {
    for (const f of ficheiros) {
      let lido;
      try {
        lido = /\.json$/i.test(f.name) ? lerJSON(await f.text()) : await lerRelatorio(f);
      } catch (e) {
        erros.push(`<span class="bad">${esc(f.name)}: ${esc(e.message === 'SEM_LINHAS' ? t.errLines : t.errRead)}</span>`);
        continue;
      }
      if (!lido.albaran) { erros.push(`<span class="bad">${esc(f.name)}: ${esc(t.errNoAlb)}</span>`); continue; }
      // já importado: avisa logo, sem passar pela revisão (o servidor volta a verificar)
      if (relatorios.some(r => r.albaran === lido.albaran) || lidos.some(x => x.lido.albaran === lido.albaran)) {
        erros.push(`<span class="bad">${esc(t.errDup(lido.albaran))}</span>`);
        continue;
      }
      lidos.push({ nome: f.name, lido, fora: new Set() });
    }
  } finally {
    $('pick').disabled = false; $('pick').textContent = t.pickBtn; $('file').value = '';
  }
  if (erros.length) { res.innerHTML = `<h3>${esc(t.resTitle)}</h3>` + erros.map(l => `<div>${l}</div>`).join(''); res.classList.remove('hide'); }
  if (!lidos.length) return;
  // a categoria que cada produto já tem na base vem preenchida; muda-se aqui
  const cats = (categorias.length && await api('api/produtos/categorias'))?.mapa || {};
  lidos.forEach(x => x.lido.itens.forEach(it => { if (it.plu && it.categoria_id == null) it.categoria_id = cats[it.plu] ?? null; }));
  previa = lidos; pvBusca = ''; pvFiltro = 'todos';
  desenharPrevia();
  $('previa').scrollIntoView({ block: 'start' });
}

function fecharPrevia() { previa = null; $('previa').classList.add('hide'); $('previa').innerHTML = ''; $('drop').classList.remove('hide'); }

function desenharPrevia() {
  const t = T(), el = $('previa');
  const naLista = new Set(lotes.map(l => `${l.plu}|${l.caducidad || ''}`));
  const ficam = previa.reduce((s, p) => s + p.lido.itens.length - p.fora.size, 0);
  const b = norm(pvBusca).trim();
  // sem validade: em todos os albaranes em revisão
  const semCad = previa.flatMap((p, k) => p.lido.itens.map((it, i) => ({ p, i, it })).filter(x => !x.it.caducidad));
  if (!semCad.length) pvFiltro = 'todos';
  const todosForaSC = semCad.length && semCad.every(x => x.p.fora.has(x.i));
  const total = previa.reduce((s, p) => s + p.lido.itens.length, 0);
  const blocos = previa.map((p, k) => {
    const rows = p.lido.itens.map((it, i) => ({ it, i }))
      .filter(({ it }) => pvFiltro !== 'semcad' || !it.caducidad)
      .filter(({ it }) => !b || norm(`${it.produto} ${it.plu || ''} ${it.lote || ''}`).includes(b))
      .map(({ it, i }) => {
        const fora = p.fora.has(i), ja = it.plu && naLista.has(`${it.plu}|${it.caducidad || ''}`);
        const meta = [it.plu && `PLU ${it.plu}`, it.lote && `${t.lot} ${it.lote}`, it.caducidad || t.noExp,
                      t.qty(it.cajas, it.unidades)].filter(Boolean).map(esc).join(' · ');
        return `<div class="pvRow${fora ? ' fora' : ''}" data-k="${k}" data-i="${i}">
          <div class="mid"><b>${esc(it.produto)}</b><small>${meta}</small>${ja ? `<span class="tag">${esc(t.pvAlready)}</span>` : ''}
            ${categorias.length && it.plu ? `<select class="pvCat" aria-label="${esc(t.catLabel)}">
              <option value="">${esc(t.pvCatNone)}</option>
              ${categorias.map(c => `<option value="${c.id}"${it.categoria_id === c.id ? ' selected' : ''}>${esc(c.nome)}</option>`).join('')}
            </select>` : ''}</div>
          <button type="button">${esc(fora ? t.pvIn : t.pvOut)}</button></div>`;
      }).join('');
    return `<section class="pvAlb"><div class="pvCab"><b>${esc(t.alb)} ${esc(p.lido.albaran)}</b>
        <small>${[p.lido.proveedor, p.lido.fecha, t.pvCount(p.lido.itens.length - p.fora.size, p.lido.itens.length)].filter(Boolean).map(esc).join(' · ')}</small></div>
      ${categorias.length ? `<label class="pvCatAlb" data-k="${k}">${esc(t.pvCatAlb)}
        <select><option value="">${esc(t.pvCatPick)}</option>${categorias.map(c => `<option value="${c.id}">${esc(c.nome)}</option>`).join('')}</select></label>` : ''}
      ${rows || `<div class="pvRow"><small>${esc(t.pvNone)}</small></div>`}</section>`;
  }).join('');
  el.innerHTML = `<div class="pvTopo"><h3>${esc(t.pvTitle)}</h3><p>${esc(t.pvHint)}</p>
      <input type="search" id="pvQ" autocomplete="off" placeholder="${esc(t.pvSearch)}" value="${esc(pvBusca)}">
      ${semCad.length ? `<div class="pvFiltros">
        <button type="button" data-f="todos" aria-pressed="${pvFiltro === 'todos'}">${esc(t.pvAll)} <small>${total}</small></button>
        <button type="button" data-f="semcad" aria-pressed="${pvFiltro === 'semcad'}">${esc(t.pvNoExp)} <small>${semCad.length}</small></button>
      </div>
      <button type="button" class="btn sec" id="pvSC">${esc(todosForaSC ? t.pvInNoExp(semCad.length) : t.pvOutNoExp(semCad.length))}</button>` : ''}</div>
    ${blocos}
    <div class="pvAcoes"><button class="btn sec" id="pvCancel">${esc(t.cancel)}</button>
      <button class="btn" id="pvOk">${esc(t.pvGo(ficam))}</button></div>`;
  $('drop').classList.add('hide');
  el.classList.remove('hide');
  el.querySelectorAll('.pvRow[data-k] button').forEach(btn => btn.onclick = () => {
    const r = btn.closest('.pvRow'), p = previa[+r.dataset.k], i = +r.dataset.i;
    p.fora.has(i) ? p.fora.delete(i) : p.fora.add(i);
    const y = window.scrollY;
    desenharPrevia(); window.scrollTo(0, y);
  });
  el.querySelectorAll('.pvCat').forEach(sel => sel.onchange = () => {
    const r = sel.closest('.pvRow');
    previa[+r.dataset.k].lido.itens[+r.dataset.i].categoria_id = sel.value ? +sel.value : null;
  });
  el.querySelectorAll('.pvCatAlb select').forEach(sel => sel.onchange = () => {
    if (!sel.value) return;
    previa[+sel.closest('.pvCatAlb').dataset.k].lido.itens.forEach(it => { if (it.plu) it.categoria_id = +sel.value; });
    const y = window.scrollY;
    desenharPrevia(); window.scrollTo(0, y);
  });
  el.querySelectorAll('.pvFiltros button').forEach(btn => btn.onclick = () => { pvFiltro = btn.dataset.f; desenharPrevia(); });
  $('pvSC')?.addEventListener('click', () => {
    // todos já fora: voltam todos; senão, saem todos
    semCad.forEach(x => todosForaSC ? x.p.fora.delete(x.i) : x.p.fora.add(x.i));
    const y = window.scrollY;
    desenharPrevia(); window.scrollTo(0, y);
  });
  $('pvQ').oninput = () => {
    pvBusca = $('pvQ').value;
    const pos = $('pvQ').selectionStart;
    desenharPrevia(); $('pvQ').focus(); $('pvQ').setSelectionRange(pos, pos);
  };
  $('pvCancel').onclick = fecharPrevia;
  $('pvOk').onclick = gravarPrevia;
}

async function gravarPrevia() {
  const t = T(), res = $('res'), lista = previa;
  if (!lista) return;
  $('pvOk').disabled = $('pvCancel').disabled = true; $('pvOk').textContent = t.sending;
  const linhas = [...res.querySelectorAll('div')].map(d => d.innerHTML);   // erros de leitura que já estavam
  try {
    for (const { nome, lido, fora } of lista) {
      const itens = lido.itens.filter((_, i) => !fora.has(i)), excluidos = lido.itens.filter((_, i) => fora.has(i));
      const r = await pedidoUser('api/importar',
        json('POST', { ...lido, itens, excluidos, ficheiro: nome }));
      if (r.erro === 'albaran_repetido') {
        linhas.push(`<span class="bad">${esc(t.errDup(r.albaran))}</span>`);
      } else if (r.erro) {
        linhas.push(`<span class="bad">${esc(nome)}: ${esc(r.erro === 'sem_albaran' ? t.errNoAlb : t.errNet)}</span>`);
      } else {
        linhas.push(`${t.resAlb(esc(r.albaran))}: ${t.resNew(r.novos)}` +
          (r.atualizados ? `, ${t.resUpd(r.atualizados)}` : '') +
          (r.ignorados ? `, ${t.resIgn(r.ignorados)}` : '') +
          (r.retirados ? `, ${t.resOut(r.retirados)}` : ''));
      }
    }
    fecharPrevia();
    res.innerHTML = `<h3>${esc(t.resTitle)}</h3>` + linhas.map(l => `<div>${l}</div>`).join('');
    res.classList.remove('hide');
    await carregarTudo();
    // o que acabou de chegar e ainda não tem categoria: classificar já
    const n = porClassificar().length;
    if (n) {
      res.insertAdjacentHTML('beforeend', `<button class="btn full" id="irClassificar" style="margin-top:10px">${esc(t.classImport(n))}</button>`);
      $('irClassificar').onclick = () => mostrar('classificar');
    }
  } finally {
    if (previa) desenharPrevia();                       // falhou a meio: a revisão continua aberta
  }
}

function desenharFontes() {
  const t = T(), el = $('srcs');
  if (!relatorios.length) { el.innerHTML = `<div class="empty">${esc(t.noSrc)}</div>`; return; }
  el.innerHTML = relatorios.map(f => `<div class="src" data-a="${esc(f.albaran || '')}">
      <span><b>${esc(t.alb)} ${esc(f.albaran || '—')}</b>
      <small>${esc(t.srcLine(f.n, f.abertos, f.fecha))}${f.proveedor ? ' · ' + esc(f.proveedor) : ''}</small></span>
      ${eAdmin() ? `<button>${esc(t.remove)}</button>` : ''}</div>`).join('');
  if (!eAdmin()) return;
  el.querySelectorAll('.src').forEach(d => d.querySelector('button').onclick = async () => {
    const a = d.dataset.a;
    if (!confirm(t.confirmRemove(a))) return;
    const r = await api(`api/relatorios/${encodeURIComponent(a)}`, { method: 'DELETE' });
    if (!r) return;
    await carregarTudo();
    // itens que também vinham noutro albarán continuam na lista, agora por esse
    if (r.passados) alert(t.removedRes(r.apagados, r.passados));
  });
}

/* ───────────────────────── 10b. Perfil (foto e nome no cabeçalho) ─────── */
/* Sem foto mostra as iniciais sobre uma cor tirada do nome, que é sempre
   a mesma para a mesma pessoa. */

const iniciais = n => String(n || '?').split(/[\s._-]+/).filter(Boolean).slice(0, 2)
  .map(p => p[0].toUpperCase()).join('') || '?';
function corDoNome(n) {
  let h = 0;
  for (const c of String(n)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 42% 42%)`;
}
function pintarAv(el, u) {
  if (!el || !u) return;
  el.textContent = iniciais(u.nome);
  el.style.backgroundColor = corDoNome(u.nome);
  el.style.backgroundImage = u.foto_v ? `url(api/utilizadores/${u.id}/foto?v=${u.foto_v})` : '';
  el.classList.toggle('tem', !!u.foto_v);
}
function pintarPerfil() {
  if (!eu) return;
  pintarAv($('meuAv'), eu);
  $('meuNome').textContent = eu.nome;
  $('users').title = eu.nome;
  pintarAv($('contaAv'), eu);
  $('contaNome').textContent = eu.nome;
  $('contaPapel').textContent = nomePapel(eu.papel);
  $('tirarAv').classList.toggle('hide', !eu.foto_v);
}

$('trocarAv').onclick = () => $('avFile').click();
$('avFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let blob;
  try { blob = await reduzir(f, 400, 0.82); } catch (err) { blob = f; }
  const r = await pedidoUser('api/minha-foto', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  if (r.erro) return msgUser(T().avatarErr, false, 'senhaMsg');
  eu = r.utilizador; pintarPerfil();
  if (eAdmin()) carregarUtilizadores();
};
$('tirarAv').onclick = async () => {
  const r = await pedidoUser('api/minha-foto', { method: 'DELETE' });
  if (r.erro) return;
  eu = r.utilizador; pintarPerfil();
  if (eAdmin()) carregarUtilizadores();
};

/* ───────────────────────── 11. Utilizadores (administrador) ────────────── */

const nomePapel = p => p === 'admin' ? T().roleAdmin : T().roleStock;

/** Como api(), mas devolve o código de erro do servidor para o mostrar. */
async function pedidoUser(url, op = {}) {
  try {
    const r = await fetch(url, { credentials: 'same-origin', ...op });
    if (r.status === 401) { mostrarLogin(); return { erro: 'sessao' }; }
    const d = await r.json().catch(() => ({}));
    return r.ok ? d : { erro: d.erro || 'outro' };
  } catch (e) { return { erro: 'outro' }; }
}
const json = (method, corpo) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });

function msgUser(texto, bom, id = 'userMsg') {
  const m = $(id);
  m.textContent = texto || ''; m.className = 'umsg ' + (bom ? 'ok' : 'bad');
}
const erroUser = c => T().uErr[c] || T().uErr.outro;

async function carregarUtilizadores() {
  const r = await api('api/utilizadores');
  if (r) { utilizadores = r.utilizadores; desenharUtilizadores(); }
}

function desenharUtilizadores() {
  const t = T();
  pintarPerfil();
  $('soAdmin').classList.toggle('hide', !eAdmin());
  if (!eAdmin()) return;
  desenharCategoriasAdmin();
  $('listaUsers').innerHTML = utilizadores.map(u => `<div class="usr" data-id="${u.id}">
      <span class="av" aria-hidden="true"></span>
      <b>${esc(u.nome)} ${u.id === eu?.id ? `<small>${esc(t.you)}</small>` : ''}</b>
      <select class="papel">${['estoquista', 'admin'].map(p =>
        `<option value="${p}"${u.papel === p ? ' selected' : ''}>${esc(nomePapel(p))}</option>`).join('')}</select>
      <button class="pw">${esc(t.setPass)}</button>
      ${u.id === eu?.id ? '' : `<button class="del">${esc(t.del)}</button>`}
    </div>`).join('');
  $('listaUsers').querySelectorAll('.usr').forEach(el => {
    const u = utilizadores.find(x => x.id === +el.dataset.id);
    pintarAv(el.querySelector('.av'), u);
    el.querySelector('.papel').onchange = async e => {
      const r = await pedidoUser(`api/utilizadores/${u.id}`, json('PATCH', { papel: e.target.value }));
      if (r.erro) { msgUser(erroUser(r.erro)); e.target.value = u.papel; return; }
      msgUser('');
      if (u.id === eu.id) { eu.papel = e.target.value; if (!eAdmin()) return desenharUtilizadores(); }
      carregarUtilizadores();
    };
    el.querySelector('.pw').onclick = async () => {
      const s = prompt(t.promptPass(u.nome));
      if (s == null) return;
      const r = await pedidoUser(`api/utilizadores/${u.id}`, json('PATCH', { senha: s }));
      msgUser(r.erro ? erroUser(r.erro) : t.passChanged(u.nome), !r.erro);
    };
    el.querySelector('.del')?.addEventListener('click', async () => {
      if (!confirm(t.confirmDelUser(u.nome))) return;
      const r = await pedidoUser(`api/utilizadores/${u.id}`, { method: 'DELETE' });
      if (r.erro) return msgUser(erroUser(r.erro));
      msgUser(''); carregarUtilizadores();
    });
  });
}

$('formSenha').onsubmit = async e => {
  e.preventDefault();
  const r = await pedidoUser('api/minha-senha',
    json('POST', { atual: $('msAtual').value, nova: $('msNova').value }));
  if (r.erro) return msgUser(erroUser(r.erro), false, 'senhaMsg');
  $('msAtual').value = ''; $('msNova').value = '';
  msgUser(T().passSaved, true, 'senhaMsg');
};

$('formUser').onsubmit = async e => {
  e.preventDefault();
  const nome = $('nuNome').value.trim();
  const r = await pedidoUser('api/utilizadores',
    json('POST', { nome, senha: $('nuSenha').value, papel: $('nuPapel').value }));
  if (r.erro) return msgUser(erroUser(r.erro));
  $('nuNome').value = ''; $('nuSenha').value = '';
  msgUser(T().userCreated(nome), true);
  carregarUtilizadores();
};

/* ───────────────────────── 12. Arranque ────────────────────────────────── */

(async function arrancar() {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  aplicarIdioma();
  let s;
  try { s = await (await fetch('api/sessao', { credentials: 'same-origin' })).json(); } catch (e) {}
  if (!s?.autenticado) return mostrarLogin();
  eu = s.utilizador;
  pintarPerfil();
  await carregarTudo();
  mostrar('lista');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
