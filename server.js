/* Controlo de Validades — servidor
   Express + SQLite. As fotos ficam em disco, não na base de dados. */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, q, importar, eliminarLote, eliminarProduto, incluirManual, apagarRelatorio, apagarCategoria, fundirProduto, FOTOS, AVATARES } = require('./db');

const PORTA = +(process.env.PORT || 3000);
const SENHA = process.env.SENHA || '';
const ADMIN = process.env.ADMIN || 'admin';
const SEGREDO = process.env.SEGREDO || crypto.randomBytes(32).toString('hex');
const DIAS_SESSAO = 60;
const PAPEIS = ['admin', 'estoquista'];

/* ── palavras-passe: scrypt com sal, nada de texto simples na base ─────── */

function hashSenha(s) {
  const sal = crypto.randomBytes(16);
  return `${sal.toString('hex')}:${crypto.scryptSync(s, sal, 64).toString('hex')}`;
}
function confereSenha(s, guardada) {
  const [sal, h] = String(guardada).split(':');
  const a = crypto.scryptSync(s, Buffer.from(sal, 'hex'), 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// para quando o utilizador não existe: gasta o mesmo tempo, não revela quais existem
const SENHA_FALSA = hashSenha(crypto.randomBytes(16).toString('hex'));

/* Primeiro arranque: sem utilizadores, cria o administrador com a SENHA do
   .env. Daí em diante as contas gerem-se na app e a SENHA já não é usada. */
if (!q.nUtilizadores.get().n) {
  if (!SENHA) {
    console.error('Falta a variável SENHA. Defina-a no .env antes de arrancar.');
    process.exit(1);
  }
  q.criarUtilizador.run({ nome: ADMIN, senha: hashSenha(SENHA), papel: 'admin',
                          criado_em: new Date().toISOString() });
  console.log(`Criado o administrador "${ADMIN}" com a SENHA do .env.`);
}
if (!process.env.SEGREDO)
  console.warn('AVISO: SEGREDO não definido — as sessões caem a cada reinício.');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);            // está atrás do Traefik

/* ── sessão: um cookie assinado, sem dependências ─────────────────────── */

/* O cookie leva id.versão.validade.assinatura. O utilizador é relido da base
   a cada pedido, por isso apagar uma conta ou mudar-lhe o papel ou a senha
   (que sobe a versão) tem efeito logo, sem esperar que a sessão expire. */

const assinar = v => crypto.createHmac('sha256', SEGREDO).update(v).digest('base64url');
function criarToken(u) {
  const corpo = `${u.id}.${u.versao}.${Date.now() + DIAS_SESSAO * 864e5}`;
  return `${corpo}.${assinar(corpo)}`;
}
function utilizadorDoToken(t) {
  const p = String(t || '').split('.');
  if (p.length !== 4) return null;
  const [id, versao, ate, sig] = p, corpo = `${id}.${versao}.${ate}`;
  const a = Buffer.from(sig), b = Buffer.from(assinar(corpo));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b) || +ate < Date.now()) return null;
  const u = q.utilizadorPorId.get(+id);
  return u && u.versao === +versao ? u : null;
}
const lerCookie = (req, nome) => (req.headers.cookie || '')
  .split(';').map(s => s.trim().split('='))
  .filter(p => p[0] === nome).map(p => decodeURIComponent(p[1] || ''))[0];

const publico = u => ({ id: u.id, nome: u.nome, papel: u.papel,
  foto_v: u.foto_em ? Date.parse(u.foto_em) : null });   // muda quando a foto muda: fura a cache

function darSessao(req, res, u) {
  res.setHeader('Set-Cookie', `sessao=${criarToken(u)}; HttpOnly; SameSite=Lax; Path=/; ` +
    `Max-Age=${DIAS_SESSAO * 86400}${req.secure ? '; Secure' : ''}`);
}

function autenticado(req, res, next) {
  req.utilizador = utilizadorDoToken(lerCookie(req, 'sessao'));
  if (req.utilizador) return next();
  res.status(401).json({ erro: 'nao_autenticado' });
}
function soAdmin(req, res, next) {
  autenticado(req, res, () => req.utilizador.papel === 'admin' ? next()
    : res.status(403).json({ erro: 'sem_permissao' }));
}

/* ── limite de tentativas falhadas ───────────────────────────────────────
   Por IP (quem tenta muitas senhas) e por utilizador (quem tenta a mesma
   conta de vários IPs). O limite por conta é mais largo, para que um
   estranho não consiga bloquear o administrador só por errar de propósito.
   Fica em memória: reiniciar o servidor limpa tudo, o que chega aqui. */

const JANELA = 15 * 60e3;
const LIMITE = { ip: 10, conta: 30 };
const falhas = new Map();                  // chave -> { n, desde }

function contagem(chave) {
  const f = falhas.get(chave);
  if (f && Date.now() - f.desde > JANELA) { falhas.delete(chave); return null; }
  return f;
}
function bloqueadoAte(chaves) {
  let ate = 0;
  for (const [chave, max] of chaves) {
    const f = contagem(chave);
    if (f && f.n >= max) ate = Math.max(ate, f.desde + JANELA);
  }
  return ate;
}
function falhou(chaves) {
  for (const [chave] of chaves) {
    const f = contagem(chave);
    if (f) f.n++; else falhas.set(chave, { n: 1, desde: Date.now() });
  }
}
setInterval(() => { for (const k of falhas.keys()) contagem(k); }, JANELA).unref();

app.post('/api/login', express.json({ limit: '1kb' }), (req, res) => {
  const nome = String(req.body?.utilizador || '').trim();
  const senha = String(req.body?.senha || '');
  const chaves = [[`ip:${req.ip}`, LIMITE.ip], [`conta:${nome.toLowerCase()}`, LIMITE.conta]];
  const ate = bloqueadoAte(chaves);
  if (ate) {
    const espera = Math.ceil((ate - Date.now()) / 1000);
    res.setHeader('Retry-After', espera);
    return res.status(429).json({ erro: 'muitas_tentativas', minutos: Math.ceil(espera / 60) });
  }
  const u = nome ? q.utilizadorPorNome.get(nome) : null;
  const ok = confereSenha(senha, u ? u.senha : SENHA_FALSA) && !!u;
  if (!ok) { falhou(chaves); return res.status(401).json({ erro: 'senha_errada' }); }
  falhas.delete(`ip:${req.ip}`);
  darSessao(req, res, u);
  res.json({ ok: true, utilizador: publico(u) });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'sessao=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/sessao', (req, res) => {
  const u = utilizadorDoToken(lerCookie(req, 'sessao'));
  res.json({ autenticado: !!u, utilizador: u ? publico(u) : null });
});

const nomeValido = n => /^[A-Za-z0-9._-]{2,32}$/.test(n || '');
const senhaValida = s => typeof s === 'string' && s.length >= 6 && s.length <= 200;

/* ── a própria senha (qualquer utilizador) ────────────────────────────── */
/* Pede a senha atual: quem pega num telemóvel com a sessão aberta não a
   consegue trocar sem a saber. */

app.post('/api/minha-senha', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const { atual, nova } = req.body || {};
  if (!confereSenha(String(atual || ''), req.utilizador.senha))
    return res.status(400).json({ erro: 'senha_atual_errada' });
  if (!senhaValida(nova)) return res.status(400).json({ erro: 'senha_curta' });
  q.mudarSenha.run(hashSenha(nova), req.utilizador.id);
  // a versão subiu e as outras sessões desta conta caem; esta recebe uma nova
  darSessao(req, res, q.utilizadorPorId.get(req.utilizador.id));
  res.json({ ok: true });
});

/* ── utilizadores (só o administrador) ────────────────────────────────── */

app.get('/api/utilizadores', soAdmin, (req, res) =>
  res.json({ utilizadores: q.utilizadores.all().map(u => ({ ...publico(u), criado_em: u.criado_em })) }));

app.post('/api/utilizadores', soAdmin, express.json({ limit: '2kb' }), (req, res) => {
  const { nome, senha, papel } = req.body || {};
  if (!nomeValido(nome)) return res.status(400).json({ erro: 'nome_invalido' });
  if (!senhaValida(senha)) return res.status(400).json({ erro: 'senha_curta' });
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: 'papel_invalido' });
  if (q.utilizadorPorNome.get(nome)) return res.status(409).json({ erro: 'nome_em_uso' });
  const r = q.criarUtilizador.run({ nome, senha: hashSenha(senha), papel,
                                    criado_em: new Date().toISOString() });
  res.json({ ok: true, id: r.lastInsertRowid });
});

app.patch('/api/utilizadores/:id', soAdmin, express.json({ limit: '2kb' }), (req, res) => {
  const u = q.utilizadorPorId.get(+req.params.id);
  if (!u) return res.status(404).json({ erro: 'nao_encontrado' });
  const { senha, papel } = req.body || {};
  if (senha != null && !senhaValida(senha)) return res.status(400).json({ erro: 'senha_curta' });
  if (papel != null && !PAPEIS.includes(papel)) return res.status(400).json({ erro: 'papel_invalido' });
  if (papel && papel !== 'admin' && u.papel === 'admin' && q.nAdmins.get().n <= 1)
    return res.status(409).json({ erro: 'ultimo_admin' });
  if (senha != null) q.mudarSenha.run(hashSenha(senha), u.id);
  if (papel && papel !== u.papel) q.mudarPapel.run(papel, u.id);
  // a versão subiu: quem mudou a própria conta recebe sessão nova, para não ficar de fora
  if (u.id === req.utilizador.id) darSessao(req, res, q.utilizadorPorId.get(u.id));
  res.json({ ok: true });
});

app.delete('/api/utilizadores/:id', soAdmin, (req, res) => {
  const u = q.utilizadorPorId.get(+req.params.id);
  if (!u) return res.status(404).json({ erro: 'nao_encontrado' });
  if (u.id === req.utilizador.id) return res.status(409).json({ erro: 'a_si_mesmo' });
  if (u.papel === 'admin' && q.nAdmins.get().n <= 1) return res.status(409).json({ erro: 'ultimo_admin' });
  q.apagarUtilizador.run(u.id);
  apagarAvatar(u.id);
  res.json({ ok: true });
});

/* ── lotes ────────────────────────────────────────────────────────────── */

const paraFora = l => ({
  id: l.id, plu: l.plu, produto: l.produto, lote: l.lote, albaran: l.albaran,
  caducidad: l.caducidad, cajas: l.cajas, unidades: l.unidades, estado: l.estado,
  importado_em: l.importado_em, vendido_em: l.vendido_em, vendido_por: l.vendido_por,
  incluido_por: l.incluido_por,
  comentario: l.comentario || null, comentario_por: l.comentario ? l.comentario_por : null,
  comentario_em: l.comentario ? l.comentario_em : null,
  // validade mudada à mão: a original (pode ser null = sem validade), quem e quando
  caducidad_mudada: l.caducidad_em ? true : false,
  caducidad_original: l.caducidad_em ? l.caducidad_original : null,
  caducidad_por: l.caducidad_em ? l.caducidad_por : null, caducidad_em: l.caducidad_em || null,
  desconto: l.desconto ? +l.desconto : null, desconto_por: l.desconto ? l.desconto_por : null,
  desconto_em: l.desconto ? l.desconto_em : null,
  foto: l.foto ? true : false, foto_por: l.foto ? l.foto_por : null,
  foto_v: l.foto ? Date.parse(l.foto_em) || null : null,  // muda quando a foto muda: fura a cache
  categoria_id: l.categoria_id ?? null,
  eans: l.eans ? l.eans.split(' ') : []          // para a pesquisa por código de barras
});

app.get('/api/lotes', autenticado, (req, res) => {
  const vendidos = req.query.vendidos === '1';
  // o histórico (quem marcou o quê) é só para o administrador
  if (vendidos && req.utilizador.papel !== 'admin') return res.status(403).json({ erro: 'sem_permissao' });
  res.json({ lotes: (vendidos ? q.vendidos : q.abertos).all().map(paraFora) });
});

// eliminar um item da lista (engano, produto que não devia estar): só administrador
app.delete('/api/lotes/:id', soAdmin, (req, res) => {
  if (!eliminarLote(+req.params.id)) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true });
});

app.post('/api/lotes/:id/vendido', autenticado, (req, res) => {
  const r = q.vender.run(new Date().toISOString(), req.utilizador.nome, +req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true });
});

/* ── incluir à mão, com leitura do código de barras ───────────────────── */

const eanOk = e => /^\d{8,14}$/.test(e || '');
const normal = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// o mesmo código pode chegar com zeros à esquerda (UPC-12, EAN-13, GTIN-14): compara-se sem eles
const semZeros = t => /^\d{8,14}$/.test(t) ? t.replace(/^0+/, '') : t;
const comEans = eans => eans.map(e => `${e} ${e.replace(/^0+/, '')}`).join(' ');
// procura um EAN tal como veio e, se não houver, com mais ou menos zeros à esquerda
function acharEan(ean) {
  const base = ean.replace(/^0+/, '');
  for (let n = base.length; n <= 14; n++) {
    const r = q.porEan.get(base.padStart(n, '0'));
    if (r) return r;
  }
  return q.porEan.get(ean);
}
const produtoFora = p => p && { plu: p.plu, nome: p.nome, foto: !!p.foto, categoria_id: p.categoria_id ?? null,
  foto_v: p.foto ? Date.parse(p.foto_em) || null : null };

/** Data DD/MM/AAAA que existe mesmo (não 31/02). */
function dataOk(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1;
}

app.get('/api/ean/:ean', autenticado, (req, res) => {
  if (!eanOk(req.params.ean)) return res.status(400).json({ erro: 'ean_invalido' });
  res.json({ ean: req.params.ean, produto: produtoFora(acharEan(req.params.ean)) || null });
});

// procura para ligar um código novo a um produto que já veio nos relatórios
app.get('/api/produtos', autenticado, (req, res) => {
  const termos = normal(req.query.q).split(/\s+/).filter(Boolean).map(semZeros);
  if (!termos.length) return res.json({ produtos: [] });
  const achados = q.todosProdutos.all()
    .filter(p => { const alvo = normal(`${p.nome} ${p.plu}`); return termos.every(t => alvo.includes(t)); })
    .slice(0, 20).map(produtoFora);
  res.json({ produtos: achados });
});

app.post('/api/lotes/manual', autenticado, express.json({ limit: '4kb' }), (req, res) => {
  const b = req.body || {};
  // primeiro valida tudo, para não deixar um produto novo criado se o pedido falhar
  const ean = b.ean ? String(b.ean).trim() : null;
  if (ean && !eanOk(ean)) return res.status(400).json({ erro: 'ean_invalido' });
  const caducidad = b.caducidad ? String(b.caducidad) : null;
  if (caducidad && !dataOk(caducidad)) return res.status(400).json({ erro: 'data_invalida' });
  const catId = b.categoria_id == null ? null : +b.categoria_id;
  if (catId !== null && !q.umaCategoria.get(catId)) return res.status(400).json({ erro: 'categoria_desconhecida' });
  const haCategorias = q.categorias.all().length > 0;
  const curto = (v, n) => v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, n);
  const lote = curto(b.lote, 64);

  // qual é o produto: um que já existe (plu), um novo (nome) ou o que o código já conhece
  let produto;
  if (b.plu) {
    produto = q.umProduto.get(String(b.plu));
    if (!produto) return res.status(404).json({ erro: 'produto_desconhecido' });
  } else if (String(b.nome || '').trim().length >= 2) {
    // um produto novo nasce já com categoria (é obrigatória quando há categorias)
    if (catId === null && haCategorias) return res.status(400).json({ erro: 'sem_categoria' });
    const nome = String(b.nome).trim().slice(0, 300);
    // se quem cria sabe o PLU (etiqueta da prateleira), o produto nasce com ele e
    // junta-se sozinho ao que vier nos albaranes; senão, fica com um código interno
    const pluReal = b.plu_novo ? String(b.plu_novo).trim() : '';
    if (pluReal && (!pluSeguro(pluReal) || pluManual(pluReal))) return res.status(400).json({ erro: 'plu_invalido' });
    let plu = pluReal || (ean ? `E${ean}` : null);
    while (!plu || (!pluReal && !ean && q.umProduto.get(plu))) plu = 'M' + crypto.randomBytes(5).toString('hex');
    if (!q.umProduto.get(plu)) q.produto.run(plu, nome);
    produto = q.umProduto.get(plu);
  } else if (ean && acharEan(ean)) {
    produto = q.umProduto.get(acharEan(ean).plu);
  } else return res.status(400).json({ erro: 'sem_produto' });

  // categoria: a escolhida passa a ser a do produto; sem escolha, o produto tem de já ter uma
  if (catId !== null) q.classificar.run(catId, produto.plu);
  else if (produto.categoria_id == null && haCategorias) return res.status(400).json({ erro: 'sem_categoria' });

  // mesmo produto com a mesma validade já na lista: não entra (ver q.naLista)
  const igual = q.naLista.get(produto.plu, caducidad);
  if (igual) return res.status(409).json({ erro: 'ja_existe', id: igual.id, produto: produto.nome,
    albaran: igual.albaran, lote: igual.lote, caducidad: igual.caducidad, incluido_por: igual.incluido_por });

  const id = incluirManual({ ean, plu: produto.plu, produto: produto.nome, lote, caducidad,
    cajas: curto(b.cajas, 10), unidades: curto(b.unidades, 10), por: req.utilizador.nome });
  res.json({ ok: true, lote: paraFora(q.porId.get(id)) });
});

/* ── base de produtos (catálogo) ─────────────────────────────────────── */
/* Cada PLU que chega num albarán fica registado sozinho (ver db.importar).
   Aqui vê-se a base e completa-se o que falta: foto, EAN, categoria, e
   juntar os criados à mão ao PLU verdadeiro. */

/** Produtos criados à mão, sem PLU: 'E'+ean ou 'M'+aleatório. */
const pluManual = p => /^E\d{8,14}$/.test(p) || /^M[0-9a-f]+$/.test(p);

app.get('/api/catalogo', autenticado, (req, res) => {
  const todos = q.catalogo.all().map(p => ({
    plu: p.plu, nome: p.nome, foto: !!p.foto, foto_v: p.foto ? Date.parse(p.foto_em) || null : null,
    foto_por: p.foto ? p.foto_por : null, categoria_id: p.categoria_id ?? null,
    eans: p.eans ? p.eans.split(' ') : [], entradas: p.entradas, ultima: p.ultima,
    criado_em: p.criado_em, manual: pluManual(p.plu), na_lista: p.na_lista }));
  const filtros = {
    todos: () => true, sem_foto: p => !p.foto, sem_ean: p => !p.eans.length,
    sem_cat: p => p.categoria_id == null, manuais: p => p.manual };
  const nOff = todos.filter(p => !p.foto && p.eans.length).length;   // candidatos a foto do Open Food Facts
  const contagem = Object.fromEntries(Object.entries(filtros).map(([k, f]) => [k, todos.filter(f).length]));
  const termos = normal(req.query.q).split(/\s+/).filter(Boolean).map(semZeros);
  const f = filtros[req.query.f] || filtros.todos;
  const lista = todos.filter(f)
    .filter(p => termos.every(t => normal(`${p.nome} ${p.plu} ${comEans(p.eans)}`).includes(t)));
  res.json({ contagem: { ...contagem, off: nOff }, total: lista.length, produtos: lista.slice(0, 300) });
});

// ligar um EAN a um produto (qualquer utilizador; é o mesmo que o botão + faz)
app.post('/api/produtos/:plu/ean', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const plu = pluSeguro(req.params.plu), ean = String(req.body?.ean || '').trim();
  if (!plu || !q.umProduto.get(plu)) return res.status(404).json({ erro: 'produto_desconhecido' });
  if (!eanOk(ean)) return res.status(400).json({ erro: 'ean_invalido' });
  const atual = q.porEan.get(ean);
  if (atual && atual.plu !== plu && !req.body?.forcar)
    return res.status(409).json({ erro: 'ean_de_outro', produto: atual.nome });
  q.ligarEan.run(ean, plu, new Date().toISOString(), req.utilizador.nome);
  res.json({ ok: true });
});

// eliminar um produto da base (cadastro errado): só administrador
app.delete('/api/produtos/:plu', soAdmin, (req, res) => {
  const plu = pluSeguro(req.params.plu);
  const r = plu && eliminarProduto(plu);
  if (!r) return res.status(404).json({ erro: 'produto_desconhecido' });
  if (r.foto) fs.rmSync(path.join(FOTOS, path.basename(r.foto)), { force: true });   // depois da base
  res.json({ ok: true, lotes: r.lotes });
});

app.delete('/api/eans/:ean', soAdmin, (req, res) => {
  res.json({ ok: true, apagados: q.apagarEan.run(String(req.params.ean)).changes });
});

// juntar um produto criado à mão ao PLU verdadeiro (qualquer utilizador; desvincular EAN continua só admin)
app.post('/api/produtos/:plu/fundir', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const de = pluSeguro(req.params.plu), para = String(req.body?.para || '').trim();
  if (!de || !q.umProduto.get(de)) return res.status(404).json({ erro: 'produto_desconhecido' });
  if (!pluManual(de)) return res.status(400).json({ erro: 'nao_manual' });
  if (!pluSeguro(para) || pluManual(para) || para === de) return res.status(400).json({ erro: 'plu_invalido' });
  const r = fundirProduto(de, para);
  try {                                        // ficheiros só depois de a base ter mudado
    if (r.foto?.mover) fs.renameSync(path.join(FOTOS, path.basename(r.foto.mover)), path.join(FOTOS, r.foto.para));
    if (r.foto?.apagar) fs.rmSync(path.join(FOTOS, path.basename(r.foto.apagar)), { force: true });
  } catch (e) { console.error('fundir: foto', e.message); }
  res.json({ ok: true, plu: para, nome: r.nome });
});

/* ── categorias ───────────────────────────────────────────────────────── */
/* Criar, renomear e apagar: só o administrador. Classificar um produto:
   qualquer utilizador. */

const CORES = ['azul', 'ambar', 'verde', 'vermelho', 'roxo', 'cinza'];
const nomeCategoria = n => String(n ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);

// a categoria de cada produto já conhecido, para a revisão do albarán vir preenchida
app.get('/api/produtos/categorias', autenticado, (req, res) =>
  res.json({ mapa: Object.fromEntries(q.mapaCategorias.all().map(p => [p.plu, p.categoria_id])) }));

app.get('/api/categorias', autenticado, (req, res) =>
  res.json({ categorias: q.categorias.all() }));

app.post('/api/categorias', soAdmin, express.json({ limit: '1kb' }), (req, res) => {
  const nome = nomeCategoria(req.body?.nome);
  if (nome.length < 2) return res.status(400).json({ erro: 'nome_invalido' });
  if (q.categoriaPorNome.get(nome)) return res.status(409).json({ erro: 'nome_em_uso' });
  const usadas = q.categorias.all().map(c => c.cor);
  const cor = CORES.includes(req.body?.cor) ? req.body.cor
    : CORES.find(c => !usadas.includes(c)) || CORES[usadas.length % CORES.length];
  const r = q.criarCategoria.run(nome, cor, new Date().toISOString());
  res.json({ ok: true, categoria: q.umaCategoria.get(r.lastInsertRowid) });
});

app.patch('/api/categorias/:id', soAdmin, express.json({ limit: '1kb' }), (req, res) => {
  const c = q.umaCategoria.get(+req.params.id);
  if (!c) return res.status(404).json({ erro: 'nao_encontrado' });
  const nome = req.body?.nome != null ? nomeCategoria(req.body.nome) : c.nome;
  const cor = req.body?.cor != null ? req.body.cor : c.cor;
  if (nome.length < 2) return res.status(400).json({ erro: 'nome_invalido' });
  if (!CORES.includes(cor)) return res.status(400).json({ erro: 'cor_invalida' });
  const outra = q.categoriaPorNome.get(nome);
  if (outra && outra.id !== c.id) return res.status(409).json({ erro: 'nome_em_uso' });
  q.mudarCategoria.run(nome, cor, c.id);
  res.json({ ok: true, categoria: q.umaCategoria.get(c.id) });
});

app.delete('/api/categorias/:id', soAdmin, (req, res) => {
  if (!q.umaCategoria.get(+req.params.id)) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true, produtos_soltos: apagarCategoria(+req.params.id) });
});

// vários de uma vez ("pôr todos os que faltam em Seco"), numa só transação
const classificarVarios = db.transaction((plus, id) => plus.reduce((n, p) => n + q.classificar.run(id, p).changes, 0));
app.post('/api/categorias/classificar', autenticado, express.json({ limit: '64kb' }), (req, res) => {
  const plus = Array.isArray(req.body?.plus) ? req.body.plus.map(pluSeguro).filter(Boolean).slice(0, 2000) : [];
  const id = req.body?.categoria_id;
  if (id !== null && !q.umaCategoria.get(+id)) return res.status(400).json({ erro: 'categoria_desconhecida' });
  res.json({ ok: true, classificados: classificarVarios(plus, id === null ? null : +id) });
});

app.put('/api/produtos/:plu/categoria', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const plu = pluSeguro(req.params.plu);
  if (!plu || !q.umProduto.get(plu)) return res.status(404).json({ erro: 'produto_desconhecido' });
  const id = req.body?.categoria_id;
  if (id !== null && !q.umaCategoria.get(+id)) return res.status(400).json({ erro: 'categoria_desconhecida' });
  q.classificar.run(id === null ? null : +id, plu);
  res.json({ ok: true });
});

// comentário de controlo interno (qualquer utilizador); vazio apaga
app.put('/api/lotes/:id/comentario', autenticado, express.json({ limit: '4kb' }), (req, res) => {
  const texto = String(req.body?.texto ?? '').replace(/\s+$/g, '').replace(/^\s+/g, '').slice(0, 500);
  const r = texto
    ? q.comentar.run(texto, req.utilizador.nome, new Date().toISOString(), +req.params.id)
    : q.comentar.run(null, null, null, +req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true, lote: paraFora(q.porId.get(+req.params.id)) });
});

/* Corrigir a validade de um item da lista (qualquer utilizador). Fica
   registada a original, quem mudou e quando; voltar à original apaga o
   registo. A regra de repetidos vale: se o mesmo produto já está na lista
   com a nova data, não muda (409 ja_existe). */
app.put('/api/lotes/:id/caducidad', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const l = q.porId.get(+req.params.id);
  if (!l || l.vendido_em) return res.status(404).json({ erro: 'nao_encontrado' });
  const nova = req.body?.caducidad ? String(req.body.caducidad) : null;
  if (nova && !dataOk(nova)) return res.status(400).json({ erro: 'data_invalida' });
  if ((nova || null) === (l.caducidad || null)) return res.json({ ok: true, lote: paraFora(l) });
  if (l.plu) {
    const outro = q.outroNaLista.get(l.plu, nova, l.id);
    if (outro) return res.status(409).json({ erro: 'ja_existe', produto: l.produto, caducidad: nova,
                                             albaran: outro.albaran, lote: outro.lote });
  }
  const original = l.caducidad_em ? l.caducidad_original : l.caducidad;
  const volta = (original || null) === nova;               // voltou à original: sem registo
  q.mudarData.run({ id: l.id, caducidad: nova, original: volta ? null : original,
                    por: volta ? null : req.utilizador.nome, em: volta ? null : new Date().toISOString() });
  res.json({ ok: true, lote: paraFora(q.porId.get(l.id)) });
});

// desconto do item (25 ou 50; null tira). Qualquer utilizador; só muda a cor do cartão
app.put('/api/lotes/:id/desconto', autenticado, express.json({ limit: '1kb' }), (req, res) => {
  const d = req.body?.desconto == null ? null : +req.body.desconto;
  if (d !== null && d !== 25 && d !== 50) return res.status(400).json({ erro: 'desconto_invalido' });
  const r = d === null ? q.descontar.run(null, null, null, +req.params.id)
    : q.descontar.run(String(d), req.utilizador.nome, new Date().toISOString(), +req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true, lote: paraFora(q.porId.get(+req.params.id)) });
});

app.post('/api/lotes/:id/repor', autenticado, (req, res) => {
  const r = q.repor.run(+req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true });
});

/* ── importação ───────────────────────────────────────────────────────── */
/* O PDF é lido no telemóvel (o leitor já existe e está testado) e o que
   chega aqui são as linhas já em JSON. */

app.post('/api/importar', soAdmin, express.json({ limit: '4mb' }), (req, res) => {
  const { albaran, proveedor, fecha, ficheiro, itens, excluidos } = req.body || {};
  const catIds = new Set(q.categorias.all().map(c => c.id));
  const limpar = l => (Array.isArray(l) ? l : []).filter(i => i && typeof i.produto === 'string' && i.produto.trim())
    .slice(0, 2000)
    .map(i => ({ plu: i.plu ? String(i.plu).slice(0, 32) : null,
                 produto: String(i.produto).slice(0, 300),
                 lote: i.lote ? String(i.lote).slice(0, 64) : null,
                 caducidad: /^\d{2}\/\d{2}\/\d{4}$/.test(i.caducidad || '') ? i.caducidad : null,
                 cajas: i.cajas, unidades: i.unidades, estado: i.estado,
                 categoria_id: catIds.has(+i.categoria_id) ? +i.categoria_id : null }));
  // itens = o que entra na lista; excluidos = o que se retirou na revisão (só histórico).
  // Pode retirar-se tudo: o albarán fica registado na mesma.
  const limpos = limpar(itens), fora = limpar(excluidos);
  if (!limpos.length && !fora.length) return res.status(400).json({ erro: 'sem_itens' });
  // o albarán é o que identifica o relatório: sem ele não há como evitar repetidos
  const alb = String(albaran ?? '').trim().slice(0, 32);
  if (!alb) return res.status(400).json({ erro: 'sem_albaran' });
  let r;
  try {
    r = importar({ albaran: alb,
                   proveedor: proveedor ? String(proveedor).slice(0, 120) : null,
                   fecha: fecha ? String(fecha).slice(0, 10) : null },
                 limpos, ficheiro ? String(ficheiro).slice(0, 200) : null, req.utilizador.nome, fora);
  } catch (e) {
    if (e.codigo !== 'albaran_repetido') throw e;
    return res.status(409).json({ erro: 'albaran_repetido', albaran: alb,
      importado_em: e.existente.importado_em, importado_por: e.existente.importado_por });
  }
  res.json({ ...r, albaran: alb });
});

app.get('/api/relatorios', autenticado, (req, res) =>
  res.json({ relatorios: q.relatorios.all() }));

app.delete('/api/relatorios/:albaran', soAdmin, (req, res) =>
  res.json(apagarRelatorio(req.params.albaran)));

/* ── foto de cada utilizador (o círculo no cabeçalho) ─────────────────── */
/* Cada um só muda a sua. Fica em dados/avatares/<id>.jpg|webp. */

const ficheiroAvatar = id => ['jpg', 'webp'].map(e => path.join(AVATARES, `${+id}.${e}`)).find(f => fs.existsSync(f));
const apagarAvatar = id => ['jpg', 'webp'].forEach(e => fs.rmSync(path.join(AVATARES, `${+id}.${e}`), { force: true }));

app.put('/api/minha-foto', autenticado,
  express.raw({ type: ['image/jpeg', 'image/webp'], limit: '1mb' }), (req, res) => {
    if (!req.body?.length) return res.status(400).json({ erro: 'sem_imagem' });
    const id = req.utilizador.id, ext = req.headers['content-type'] === 'image/webp' ? 'webp' : 'jpg';
    apagarAvatar(id);
    fs.writeFileSync(path.join(AVATARES, `${id}.${ext}`), req.body);
    q.fotoUtilizador.run(new Date().toISOString(), id);
    res.json({ ok: true, utilizador: publico(q.utilizadorPorId.get(id)) });
  });

app.delete('/api/minha-foto', autenticado, (req, res) => {
  apagarAvatar(req.utilizador.id);
  q.fotoUtilizador.run(null, req.utilizador.id);
  res.json({ ok: true, utilizador: publico(q.utilizadorPorId.get(req.utilizador.id)) });
});

app.get('/api/utilizadores/:id/foto', autenticado, (req, res) => {
  const f = ficheiroAvatar(req.params.id);
  if (!f) return res.status(404).end();
  res.type(f.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(f).pipe(res);
});

/* ── fotos ────────────────────────────────────────────────────────────── */
/* O telemóvel reduz a imagem antes de a enviar, por isso aqui só se grava. */

const pluSeguro = p => /^[A-Za-z0-9_-]{1,32}$/.test(p || '') ? p : null;

app.put('/api/produtos/:plu/foto', autenticado,
  express.raw({ type: ['image/jpeg', 'image/webp'], limit: '3mb' }), (req, res) => {
    const plu = pluSeguro(req.params.plu);
    if (!plu) return res.status(400).json({ erro: 'plu_invalido' });
    if (!req.body?.length) return res.status(400).json({ erro: 'sem_imagem' });
    if (!q.umProduto.get(plu)) return res.status(404).json({ erro: 'produto_desconhecido' });

    const ext = req.headers['content-type'] === 'image/webp' ? 'webp' : 'jpg';
    const nome = `${plu}.${ext}`;
    fs.writeFileSync(path.join(FOTOS, nome), req.body);
    for (const outro of ['jpg', 'webp'])                       // não deixa a antiga para trás
      if (outro !== ext) fs.rmSync(path.join(FOTOS, `${plu}.${outro}`), { force: true });
    q.porFoto.run(nome, new Date().toISOString(), req.utilizador.nome, plu);
    res.json({ ok: true });
  });

/* ── Open Food Facts ─────────────────────────────────────────────────────
   Base pública de produtos (https://world.openfoodfacts.org): pelo EAN dá
   nome, marca e foto. Serve para produtos de marca; os frescos e os de
   marca própria quase nunca lá estão. As fotos têm licença CC BY-SA:
   guardam-se com o crédito "Open Food Facts". Uma cópia fica no servidor,
   como as tiradas com o telemóvel; o app não depende do site deles.
   Só se envia o EAN; o pedido identifica-se com um nome genérico. */

const OFF_UA = 'ValidadesApp/1.0';
const OFF_IMG = /^https:\/\/(images|static)\.openfoodfacts\.org\//;
const offCache = new Map();                    // ean -> { em, dados } (6 h; também os não encontrados)

async function consultarOFF(ean) {
  const c = offCache.get(ean);
  if (c && Date.now() - c.em < 6 * 3600e3) return c.dados;
  const campos = 'product_name,product_name_es,brands,quantity,image_front_url,selected_images';
  const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${ean}.json?fields=${campos}`,
    { headers: { 'User-Agent': OFF_UA }, signal: AbortSignal.timeout(8000) });
  if (!r.ok && r.status !== 404) throw new Error(`off_${r.status}`);
  const j = await r.json().catch(() => ({}));
  let dados = null;
  if (j.status === 1 && j.product) {
    const p = j.product, f = p.selected_images?.front?.display || {};
    const img = [f.es, f.ca, p.image_front_url, ...Object.values(f)].find(u => OFF_IMG.test(u || '')) || null;
    dados = {
      nome: String(p.product_name_es || p.product_name || '').trim().slice(0, 200) || null,
      marca: String(p.brands || '').split(',')[0].trim().slice(0, 80) || null,
      quantidade: String(p.quantity || '').trim().slice(0, 40) || null,
      imagem: img
    };
  }
  offCache.set(ean, { em: Date.now(), dados });
  return dados;
}

/** Descarrega a foto do Open Food Facts e guarda-a como foto do produto. */
async function guardarFotoOFF(plu, url) {
  if (!OFF_IMG.test(url)) throw new Error('url');
  const r = await fetch(url, { headers: { 'User-Agent': OFF_UA }, signal: AbortSignal.timeout(10000) });
  const tipo = (r.headers.get('content-type') || '').split(';')[0];
  if (!r.ok || !['image/jpeg', 'image/webp'].includes(tipo)) throw new Error('imagem');
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length > 3 * 1024 * 1024) throw new Error('imagem');
  const ext = tipo === 'image/webp' ? 'webp' : 'jpg', nome = `${plu}.${ext}`;
  fs.writeFileSync(path.join(FOTOS, nome), buf);
  for (const outro of ['jpg', 'webp']) if (outro !== ext) fs.rmSync(path.join(FOTOS, `${plu}.${outro}`), { force: true });
  const em = new Date().toISOString();
  q.porFoto.run(nome, em, 'Open Food Facts', plu);
  return Date.parse(em);
}

// o que o Open Food Facts sabe de um EAN (sem gravar nada)
app.get('/api/off/:ean', autenticado, async (req, res) => {
  const ean = String(req.params.ean);
  if (!eanOk(ean)) return res.status(400).json({ erro: 'ean_invalido' });
  try { res.json({ produto: await consultarOFF(ean) }); }
  catch (e) { res.status(502).json({ erro: 'off_indisponivel' }); }
});

// pôr a foto do Open Food Facts num produto (pelo EAN dado ou pelos que o produto tem)
app.post('/api/produtos/:plu/foto-off', autenticado, express.json({ limit: '1kb' }), async (req, res) => {
  const plu = pluSeguro(req.params.plu);
  if (!plu || !q.umProduto.get(plu)) return res.status(404).json({ erro: 'produto_desconhecido' });
  const dado = String(req.body?.ean || '');
  const eans = eanOk(dado) ? [dado] : q.eansDoProduto.all(plu).map(e => e.ean);
  if (!eans.length) return res.status(400).json({ erro: 'sem_ean' });
  try {
    for (const ean of eans) {
      const d = await consultarOFF(ean);
      if (d?.imagem) return res.json({ ok: true, foto_v: await guardarFotoOFF(plu, d.imagem), ean });
    }
    res.status(404).json({ erro: 'sem_foto_off' });
  } catch (e) { res.status(502).json({ erro: 'off_indisponivel' }); }
});

/* Em lote (só administrador): os produtos sem foto que têm EAN, uns poucos
   por pedido e com pausa, para não sobrecarregar o Open Food Facts (o app
   chama de novo enquanto houver restantes). Um EAN já tentado não se repete
   durante 24 h. */
const offTentado = new Map();                  // plu -> quando
app.post('/api/fotos-off', soAdmin, async (req, res) => {
  const agora = Date.now();
  const todos = q.semFotoComEan.all().filter(p => !(agora - (offTentado.get(p.plu) || 0) < 24 * 3600e3));
  const lote = todos.slice(0, 20);
  let encontrados = 0;
  try {
    for (const p of lote) {
      offTentado.set(p.plu, Date.now());
      for (const ean of p.eans.split(' ')) {
        const d = await consultarOFF(ean);
        if (d?.imagem) { await guardarFotoOFF(p.plu, d.imagem).then(() => encontrados++, () => {}); break; }
      }
      await new Promise(r => setTimeout(r, 400));
    }
  } catch (e) { return res.status(502).json({ erro: 'off_indisponivel', encontrados }); }
  res.json({ feitos: lote.length, encontrados, restantes: todos.length - lote.length });
});

app.get('/api/produtos/:plu/foto', autenticado, (req, res) => {
  const plu = pluSeguro(req.params.plu);
  const p = plu && q.umProduto.get(plu);
  if (!p?.foto) return res.status(404).end();
  const f = path.join(FOTOS, path.basename(p.foto));
  if (!fs.existsSync(f)) return res.status(404).end();
  res.type(f.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(f).pipe(res);
});

app.delete('/api/produtos/:plu/foto', autenticado, (req, res) => {
  const plu = pluSeguro(req.params.plu);
  const p = plu && q.umProduto.get(plu);
  if (p?.foto) fs.rmSync(path.join(FOTOS, path.basename(p.foto)), { force: true });
  if (plu) q.porFoto.run(null, null, null, plu);
  res.json({ ok: true });
});

/* ── o que costuma caducar sem sair ───────────────────────────────────── */

app.get('/api/caducados', autenticado, (req, res) =>
  res.json({ produtos: q.caducados.all() }));

/* ── frontend ─────────────────────────────────────────────────────────── */

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
app.use((req, res) => res.status(404).json({ erro: 'nao_encontrado' }));

app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ erro: 'ficheiro_grande' });
  console.error(err);
  res.status(500).json({ erro: 'erro_interno' });
});

const servidor = app.listen(PORTA, () => console.log(`à escuta na porta ${PORTA}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => servidor.close(() => process.exit(0)));
