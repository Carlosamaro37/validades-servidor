/* Controlo de Validades — servidor
   Express + SQLite. As fotos ficam em disco, não na base de dados. */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { q, importar, apagarRelatorio, FOTOS } = require('./db');

const PORTA = +(process.env.PORT || 3000);
const SENHA = process.env.SENHA || '';
const SEGREDO = process.env.SEGREDO || crypto.randomBytes(32).toString('hex');
const DIAS_SESSAO = 60;

if (!SENHA) {
  console.error('Falta a variável SENHA. Defina-a no .env antes de arrancar.');
  process.exit(1);
}
if (!process.env.SEGREDO)
  console.warn('AVISO: SEGREDO não definido — as sessões caem a cada reinício.');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);            // está atrás do Traefik

/* ── sessão: um cookie assinado, sem dependências ─────────────────────── */

const assinar = v => crypto.createHmac('sha256', SEGREDO).update(v).digest('base64url');
function criarToken() {
  const ate = Date.now() + DIAS_SESSAO * 864e5;
  return `${ate}.${assinar(String(ate))}`;
}
function tokenValido(t) {
  const [ate, sig] = String(t || '').split('.');
  if (!ate || !sig || +ate < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(assinar(ate));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const lerCookie = (req, nome) => (req.headers.cookie || '')
  .split(';').map(s => s.trim().split('='))
  .filter(p => p[0] === nome).map(p => decodeURIComponent(p[1] || ''))[0];

function autenticado(req, res, next) {
  if (tokenValido(lerCookie(req, 'sessao'))) return next();
  res.status(401).json({ erro: 'nao_autenticado' });
}

app.post('/api/login', express.json({ limit: '1kb' }), (req, res) => {
  const dada = Buffer.from(String(req.body?.senha || ''));
  const real = Buffer.from(SENHA);
  const ok = dada.length === real.length && crypto.timingSafeEqual(dada, real);
  if (!ok) return res.status(401).json({ erro: 'senha_errada' });
  res.setHeader('Set-Cookie', `sessao=${criarToken()}; HttpOnly; SameSite=Lax; Path=/; ` +
    `Max-Age=${DIAS_SESSAO * 86400}${req.secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'sessao=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/sessao', (req, res) =>
  res.json({ autenticado: tokenValido(lerCookie(req, 'sessao')) }));

/* ── lotes ────────────────────────────────────────────────────────────── */

const paraFora = l => ({
  id: l.id, plu: l.plu, produto: l.produto, lote: l.lote, albaran: l.albaran,
  caducidad: l.caducidad, cajas: l.cajas, unidades: l.unidades, estado: l.estado,
  importado_em: l.importado_em, vendido_em: l.vendido_em, foto: l.foto ? true : false
});

app.get('/api/lotes', autenticado, (req, res) => {
  const vendidos = req.query.vendidos === '1';
  res.json({ lotes: (vendidos ? q.vendidos : q.abertos).all().map(paraFora) });
});

app.post('/api/lotes/:id/vendido', autenticado, (req, res) => {
  const r = q.vender.run(new Date().toISOString(), +req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true });
});

app.post('/api/lotes/:id/repor', autenticado, (req, res) => {
  const r = q.repor.run(+req.params.id);
  if (!r.changes) return res.status(404).json({ erro: 'nao_encontrado' });
  res.json({ ok: true });
});

/* ── importação ───────────────────────────────────────────────────────── */
/* O PDF é lido no telemóvel (o leitor já existe e está testado) e o que
   chega aqui são as linhas já em JSON. */

app.post('/api/importar', autenticado, express.json({ limit: '4mb' }), (req, res) => {
  const { albaran, proveedor, fecha, ficheiro, itens } = req.body || {};
  if (!Array.isArray(itens) || !itens.length)
    return res.status(400).json({ erro: 'sem_itens' });
  const limpos = itens.filter(i => i && typeof i.produto === 'string' && i.produto.trim())
    .slice(0, 2000)
    .map(i => ({ plu: i.plu ? String(i.plu).slice(0, 32) : null,
                 produto: String(i.produto).slice(0, 300),
                 lote: i.lote ? String(i.lote).slice(0, 64) : null,
                 caducidad: /^\d{2}\/\d{2}\/\d{4}$/.test(i.caducidad || '') ? i.caducidad : null,
                 cajas: i.cajas, unidades: i.unidades, estado: i.estado }));
  if (!limpos.length) return res.status(400).json({ erro: 'sem_itens' });
  const r = importar({ albaran: albaran ? String(albaran).slice(0, 32) : null,
                       proveedor: proveedor ? String(proveedor).slice(0, 120) : null,
                       fecha: fecha ? String(fecha).slice(0, 10) : null },
                     limpos, ficheiro ? String(ficheiro).slice(0, 200) : null);
  res.json({ ...r, albaran: albaran || null });
});

app.get('/api/relatorios', autenticado, (req, res) =>
  res.json({ relatorios: q.relatorios.all() }));

app.delete('/api/relatorios/:albaran', autenticado, (req, res) =>
  res.json({ apagados: apagarRelatorio(req.params.albaran) }));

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
    q.porFoto.run(nome, new Date().toISOString(), plu);
    res.json({ ok: true });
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
  if (plu) q.porFoto.run(null, null, plu);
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
