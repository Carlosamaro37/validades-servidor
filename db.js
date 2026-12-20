/* Esquema e acesso à base de dados (SQLite).
   Um ficheiro .db + a pasta das fotos é tudo o que há para copiar. */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DIR = process.env.DATA_DIR || path.join(__dirname, 'dados');
const FOTOS = path.join(DIR, 'fotos');
const AVATARES = path.join(DIR, 'avatares');          // foto de cada utilizador: <id>.jpg
fs.mkdirSync(FOTOS, { recursive: true });
fs.mkdirSync(AVATARES, { recursive: true });

const db = new Database(path.join(DIR, 'validades.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const haviaCategorias = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'categorias'`).get();

db.exec(`
/* Categorias (Refrigerados, Seco, …): criadas pelo administrador. O relatório
   não diz a categoria, por isso ela fica no produto e vale para todos os
   albaranes seguintes desse PLU. */
CREATE TABLE IF NOT EXISTS categorias (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  nome      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  cor       TEXT NOT NULL,
  ordem     INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS produtos (
  plu        TEXT PRIMARY KEY,
  nome       TEXT NOT NULL,
  foto       TEXT,                       -- nome do ficheiro em dados/fotos
  foto_em    TEXT
);

CREATE TABLE IF NOT EXISTS relatorios (
  albaran     TEXT PRIMARY KEY,
  proveedor   TEXT,
  fecha       TEXT,
  ficheiro    TEXT,
  importado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lotes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  chave        TEXT NOT NULL UNIQUE,     -- albaran|plu|lote, com '' no que faltar:
                                         -- em SQLite os NULL não colidem em UNIQUE
  plu          TEXT,
  produto      TEXT NOT NULL,
  lote         TEXT,
  albaran      TEXT,
  caducidad    TEXT,                     -- DD/MM/AAAA, ou NULL se o produto não tem
  cajas        TEXT,
  unidades     TEXT,
  estado       TEXT DEFAULT 'ok',        -- ok | incidencia
  importado_em TEXT NOT NULL,
  vendido_em   TEXT                      -- preenchido = já saiu da prateleira
);

CREATE TABLE IF NOT EXISTS utilizadores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  nome       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha      TEXT NOT NULL,              -- scrypt, "sal:hash" em hex
  papel      TEXT NOT NULL CHECK (papel IN ('admin', 'estoquista')),
  versao     INTEGER NOT NULL DEFAULT 0, -- sobe ao mudar senha ou papel: as sessões antigas caem
  criado_em  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS i_lotes_abertos ON lotes (vendido_em, caducidad);
CREATE INDEX IF NOT EXISTS i_lotes_plu     ON lotes (plu);

/* Código de barras (EAN) -> produto. Os relatórios não trazem o EAN, por isso
   a app aprende-o: a primeira vez que um código é lido, alguém diz a que
   produto pertence. Produtos criados à mão, sem PLU, recebem plu 'E'+ean
   (ou 'M'+aleatório sem código), para terem foto e pesquisa como os outros. */
CREATE TABLE IF NOT EXISTS eans (
  ean        TEXT PRIMARY KEY,
  plu        TEXT NOT NULL,
  criado_em  TEXT NOT NULL,
  criado_por TEXT
);
`);

/* Colunas acrescentadas depois da primeira versão: bases antigas recebem-nas
   aqui, sem perder nada. Guarda-se o nome, não o id, para o registo continuar
   legível mesmo que a conta seja apagada. */
if (!db.prepare(`SELECT 1 FROM pragma_table_info('produtos') WHERE name = 'categoria_id'`).get())
  db.exec(`ALTER TABLE produtos ADD COLUMN categoria_id INTEGER`);

// só na primeira vez: as duas que chegam em cada albarán
if (!haviaCategorias) {
  const ins = db.prepare(`INSERT INTO categorias (nome, cor, ordem, criado_em) VALUES (?, ?, ?, ?)`);
  ins.run('Refrigerados', 'azul', 1, new Date().toISOString());
  ins.run('Seco', 'ambar', 2, new Date().toISOString());
}

/* Quando cada produto entrou na base. Os que já existiam recebem a data do
   primeiro lote que tiveram. */
if (!db.prepare(`SELECT 1 FROM pragma_table_info('produtos') WHERE name = 'criado_em'`).get()) {
  db.exec(`ALTER TABLE produtos ADD COLUMN criado_em TEXT`);
  db.exec(`UPDATE produtos SET criado_em = (SELECT MIN(importado_em) FROM lotes l WHERE l.plu = produtos.plu)`);
}

for (const [tabela, coluna] of [['lotes', 'vendido_por'], ['produtos', 'foto_por'], ['utilizadores', 'foto_em'], ['relatorios', 'importado_por'], ['lotes', 'incluido_por'],
                               // comentário de controlo interno: não entra em nenhuma regra
                               ['lotes', 'comentario'], ['lotes', 'comentario_por'], ['lotes', 'comentario_em'],
                               // validade corrigida à mão: fica a original, quem e quando
                               ['lotes', 'caducidad_original'], ['lotes', 'caducidad_por'], ['lotes', 'caducidad_em'],
                               // desconto marcado no cartão (25 ou 50): só visual, não muda regras
                               ['lotes', 'desconto'], ['lotes', 'desconto_por'], ['lotes', 'desconto_em']])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(tabela, coluna))
    db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} TEXT`);

/* Todas as linhas de cada albarán, também as que a regra de repetidos
   ignorou (lote_id NULL). Servem para apagar um albarán sem perder nada:
   um item que também veio noutro albarán passa para esse, em vez de sumir.
   lote_id = o item da lista que esta linha criou ou que passou a ser seu. */
db.exec(`
CREATE TABLE IF NOT EXISTS albaran_linhas (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  albaran   TEXT NOT NULL,
  plu       TEXT,
  produto   TEXT NOT NULL,
  lote      TEXT,
  caducidad TEXT,
  cajas     TEXT,
  unidades  TEXT,
  estado    TEXT,
  lote_id   INTEGER
);
CREATE INDEX IF NOT EXISTS i_linhas_alb ON albaran_linhas (albaran);
CREATE INDEX IF NOT EXISTS i_linhas_plu ON albaran_linhas (plu, caducidad);
`);
// bases antigas: as linhas que já estão na lista passam a ter o seu registo
if (!db.prepare(`SELECT 1 FROM albaran_linhas LIMIT 1`).get())
  db.exec(`INSERT INTO albaran_linhas (albaran, plu, produto, lote, caducidad, cajas, unidades, estado, lote_id)
    SELECT albaran, plu, produto, lote, caducidad, cajas, unidades, estado, id FROM lotes WHERE albaran IS NOT NULL ORDER BY id`);

/* ── ordenação por validade ──────────────────────────────────────────────
   As datas estão em DD/MM/AAAA para serem lidas tal como vêm no albarán.
   Para ordenar e comparar converte-se para AAAA-MM-DD em SQL; os produtos
   sem validade ficam no fim.                                             */
const ISO = `CASE WHEN caducidad LIKE '__/__/____'
  THEN substr(caducidad,7,4)||'-'||substr(caducidad,4,2)||'-'||substr(caducidad,1,2) END`;

const SEL = `SELECT l.*, ${ISO} AS iso, p.foto AS foto, p.foto_em AS foto_em, p.foto_por AS foto_por,
             p.categoria_id AS categoria_id,
             (SELECT group_concat(e.ean, ' ') FROM eans e WHERE e.plu = l.plu) AS eans
             FROM lotes l LEFT JOIN produtos p ON p.plu = l.plu`;

const q = {
  abertos:   db.prepare(`${SEL} WHERE l.vendido_em IS NULL ORDER BY iso IS NULL, iso, l.produto`),
  vendidos:  db.prepare(`${SEL} WHERE l.vendido_em IS NOT NULL ORDER BY l.vendido_em DESC LIMIT 300`),
  porId:     db.prepare(`${SEL} WHERE l.id = ?`),

  existeLote: db.prepare(`SELECT id FROM lotes WHERE chave = ?`),
  inserirLote: db.prepare(`INSERT INTO lotes
    (chave, plu, produto, lote, albaran, caducidad, cajas, unidades, estado, importado_em)
    VALUES (@chave, @plu, @produto, @lote, @albaran, @caducidad, @cajas, @unidades, @estado, @importado_em)
    ON CONFLICT (chave) DO UPDATE SET
      produto = excluded.produto,
      caducidad = CASE WHEN lotes.caducidad_em IS NULL THEN excluded.caducidad ELSE lotes.caducidad END,
      cajas = excluded.cajas, unidades = excluded.unidades, estado = excluded.estado`),

  // a base de produtos: cada PLU novo que chega fica registado; um que já existe
  // só atualiza o nome, e mantém foto, categoria e EAN
  produto: db.prepare(`INSERT INTO produtos (plu, nome, criado_em)
    VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT (plu) DO UPDATE SET nome = excluded.nome`),
  catalogo: db.prepare(`SELECT p.plu, p.nome, p.foto, p.foto_em, p.foto_por, p.categoria_id, p.criado_em,
      (SELECT group_concat(e.ean, ' ') FROM eans e WHERE e.plu = p.plu) AS eans,
      (SELECT COUNT(*) FROM lotes l WHERE l.plu = p.plu) AS entradas,
      (SELECT MAX(l.importado_em) FROM lotes l WHERE l.plu = p.plu) AS ultima,
      (SELECT COUNT(*) FROM lotes l WHERE l.plu = p.plu AND l.vendido_em IS NULL) AS na_lista
    FROM produtos p ORDER BY p.nome`),
  apagarEan: db.prepare(`DELETE FROM eans WHERE ean = ?`),
  porFoto: db.prepare(`UPDATE produtos SET foto = ?, foto_em = ?, foto_por = ? WHERE plu = ?`),
  umProduto: db.prepare(`SELECT * FROM produtos WHERE plu = ?`),
  todosProdutos: db.prepare(`SELECT plu, nome, foto, foto_em, categoria_id FROM produtos ORDER BY nome`),

  categorias: db.prepare(`SELECT id, nome, cor, ordem FROM categorias ORDER BY ordem, nome`),
  umaCategoria: db.prepare(`SELECT * FROM categorias WHERE id = ?`),
  categoriaPorNome: db.prepare(`SELECT * FROM categorias WHERE nome = ?`),
  criarCategoria: db.prepare(`INSERT INTO categorias (nome, cor, ordem, criado_em)
    VALUES (?, ?, (SELECT IFNULL(MAX(ordem), 0) + 1 FROM categorias), ?)`),
  mudarCategoria: db.prepare(`UPDATE categorias SET nome = ?, cor = ? WHERE id = ?`),
  soltarCategoria: db.prepare(`UPDATE produtos SET categoria_id = NULL WHERE categoria_id = ?`),
  apagarCategoria: db.prepare(`DELETE FROM categorias WHERE id = ?`),
  classificar: db.prepare(`UPDATE produtos SET categoria_id = ? WHERE plu = ?`),
  // produtos sem foto que têm EAN: candidatos a foto do Open Food Facts
  semFotoComEan: db.prepare(`SELECT p.plu, (SELECT group_concat(e.ean, ' ') FROM eans e WHERE e.plu = p.plu) AS eans
    FROM produtos p WHERE p.foto IS NULL AND EXISTS (SELECT 1 FROM eans e WHERE e.plu = p.plu) ORDER BY p.nome`),
  mapaCategorias: db.prepare(`SELECT plu, categoria_id FROM produtos WHERE categoria_id IS NOT NULL`),

  porEan: db.prepare(`SELECT e.ean, p.plu, p.nome, p.foto, p.foto_em, p.categoria_id
    FROM eans e JOIN produtos p ON p.plu = e.plu WHERE e.ean = ?`),
  ligarEan: db.prepare(`INSERT INTO eans (ean, plu, criado_em, criado_por) VALUES (?, ?, ?, ?)
    ON CONFLICT (ean) DO UPDATE SET plu = excluded.plu, criado_em = excluded.criado_em,
      criado_por = excluded.criado_por`),
  eansDoProduto: db.prepare(`SELECT ean FROM eans WHERE plu = ?`),

  /* Regra da lista: o mesmo produto (PLU; o EAN leva ao PLU) com a mesma
     validade só aparece uma vez. Vale para a importação e para o botão +;
     o lote, as quantidades e o comentário não contam. Só se compara com o
     que ainda está na lista: o que já saiu (vendido) não bloqueia. */
  naLista: db.prepare(`SELECT id, albaran, lote, caducidad, incluido_por FROM lotes
    WHERE vendido_em IS NULL AND plu = ? AND IFNULL(caducidad, '') = IFNULL(?, '') LIMIT 1`),
  inserirManual: db.prepare(`INSERT INTO lotes
    (chave, plu, produto, lote, albaran, caducidad, cajas, unidades, estado, importado_em, incluido_por)
    VALUES (@chave, @plu, @produto, @lote, NULL, @caducidad, @cajas, @unidades, 'ok', @importado_em, @incluido_por)`),

  vender:  db.prepare(`UPDATE lotes SET vendido_em = ?, vendido_por = ? WHERE id = ? AND vendido_em IS NULL`),
  // o mesmo que naLista, sem contar o próprio item (para mudar a validade)
  outroNaLista: db.prepare(`SELECT id, albaran, lote, caducidad FROM lotes
    WHERE vendido_em IS NULL AND plu = ? AND IFNULL(caducidad, '') = IFNULL(?, '') AND id <> ? LIMIT 1`),
  mudarData: db.prepare(`UPDATE lotes SET caducidad = @caducidad, caducidad_original = @original,
    caducidad_por = @por, caducidad_em = @em WHERE id = @id AND vendido_em IS NULL`),
  descontar: db.prepare(`UPDATE lotes SET desconto = ?, desconto_por = ?, desconto_em = ? WHERE id = ? AND vendido_em IS NULL`),
  comentar: db.prepare(`UPDATE lotes SET comentario = ?, comentario_por = ?, comentario_em = ? WHERE id = ?`),
  repor:   db.prepare(`UPDATE lotes SET vendido_em = NULL, vendido_por = NULL WHERE id = ?`),

  // sem ON CONFLICT: um albarán repetido tem de falhar, não atualizar o que já existe
  relatorio: db.prepare(`INSERT INTO relatorios (albaran, proveedor, fecha, ficheiro, importado_em, importado_por)
    VALUES (@albaran, @proveedor, @fecha, @ficheiro, @importado_em, @importado_por)`),
  umRelatorio: db.prepare(`SELECT * FROM relatorios WHERE albaran = ?`),
  relatorios: db.prepare(`SELECT r.*,
      (SELECT COUNT(*) FROM lotes l WHERE l.albaran = r.albaran) AS n,
      (SELECT COUNT(*) FROM lotes l WHERE l.albaran = r.albaran AND l.vendido_em IS NULL) AS abertos
    FROM relatorios r ORDER BY r.importado_em DESC`),
  apagarRel:   db.prepare(`DELETE FROM relatorios WHERE albaran = ?`),
  linha: db.prepare(`INSERT INTO albaran_linhas (albaran, plu, produto, lote, caducidad, cajas, unidades, estado, lote_id)
    VALUES (@albaran, @plu, @produto, @lote, @caducidad, @cajas, @unidades, @estado, @lote_id)`),
  lotesDoAlb: db.prepare(`SELECT id, plu, caducidad, caducidad_original, caducidad_em FROM lotes WHERE albaran = ?`),
  // uma linha de outro albarán que foi ignorada por este item já estar na lista
  cobertura: db.prepare(`SELECT l.*, r.importado_em FROM albaran_linhas l JOIN relatorios r ON r.albaran = l.albaran
    WHERE l.albaran <> ? AND l.lote_id IS NULL AND l.plu = ? AND IFNULL(l.caducidad, '') = IFNULL(?, '')
    ORDER BY l.id LIMIT 1`),
  passarLote: db.prepare(`UPDATE lotes SET albaran = @albaran, chave = @chave, produto = @produto, lote = @lote,
    cajas = @cajas, unidades = @unidades, estado = @estado, importado_em = @importado_em WHERE id = @id`),
  linhaDoLote: db.prepare(`UPDATE albaran_linhas SET lote_id = ? WHERE id = ?`),
  apagarLote: db.prepare(`DELETE FROM lotes WHERE id = ?`),
  // lote_id 0 = item eliminado pelo administrador: a linha fica no histórico do
  // albarán, mas não cobre nada (não volta sozinho ao apagar outro albarán)
  linhaEliminada: db.prepare(`UPDATE albaran_linhas SET lote_id = 0 WHERE lote_id = ?`),
  apagarLinhas: db.prepare(`DELETE FROM albaran_linhas WHERE albaran = ?`),

  utilizadores: db.prepare(`SELECT id, nome, papel, criado_em, foto_em FROM utilizadores ORDER BY nome`),
  fotoUtilizador: db.prepare(`UPDATE utilizadores SET foto_em = ? WHERE id = ?`),   // não sobe a versão: a sessão fica
  nUtilizadores: db.prepare(`SELECT COUNT(*) AS n FROM utilizadores`),
  nAdmins:      db.prepare(`SELECT COUNT(*) AS n FROM utilizadores WHERE papel = 'admin'`),
  utilizadorPorNome: db.prepare(`SELECT * FROM utilizadores WHERE nome = ?`),
  utilizadorPorId:   db.prepare(`SELECT * FROM utilizadores WHERE id = ?`),
  criarUtilizador: db.prepare(`INSERT INTO utilizadores (nome, senha, papel, criado_em)
    VALUES (@nome, @senha, @papel, @criado_em)`),
  mudarSenha: db.prepare(`UPDATE utilizadores SET senha = ?, versao = versao + 1 WHERE id = ?`),
  mudarPapel: db.prepare(`UPDATE utilizadores SET papel = ?, versao = versao + 1 WHERE id = ?`),
  apagarUtilizador: db.prepare(`DELETE FROM utilizadores WHERE id = ?`),

  /* produtos que costumam chegar ao fim do prazo sem sair: a marcação de
     venda é o que permite responder a isto mais tarde */
  caducados: db.prepare(`SELECT produto, plu, COUNT(*) AS n FROM lotes
    WHERE vendido_em IS NULL AND ${ISO} < date('now') GROUP BY plu ORDER BY n DESC LIMIT 50`)
};

/** Guarda um relatório inteiro numa só transação. O número do albarán
    identifica o relatório: se já existe, nada é gravado e lança um erro
    com codigo 'albaran_repetido' e o registo que já lá está. A verificação
    fica dentro da transação para que dois envios ao mesmo tempo não passem
    os dois. */
const importar = db.transaction((cab, itens, ficheiro, por, excluidos = []) => {
  const existente = q.umRelatorio.get(cab.albaran);
  if (existente) throw Object.assign(new Error('albaran_repetido'), { codigo: 'albaran_repetido', existente });
  const agora = new Date().toISOString();
  let novos = 0, atualizados = 0, ignorados = 0;
  for (const it of itens) {
    const linha = {
      plu: it.plu || null, produto: it.produto, lote: it.lote || null,
      albaran: cab.albaran || null, caducidad: it.caducidad || null,
      cajas: it.cajas == null ? null : String(it.cajas),
      unidades: it.unidades == null ? null : String(it.unidades),
      estado: it.estado === 'incidencia' ? 'incidencia' : 'ok',
      importado_em: agora
    };
    linha.chave = [linha.albaran || '', linha.plu || '', linha.lote || ''].join('|');
    if (linha.plu) q.produto.run(linha.plu, linha.produto);   // a base de produtos regista sempre
    if (linha.plu && it.categoria_id) q.classificar.run(it.categoria_id, linha.plu);   // escolhida na revisão
    const registo = { albaran: linha.albaran, plu: linha.plu, produto: linha.produto, lote: linha.lote,
                      caducidad: linha.caducidad, cajas: linha.cajas, unidades: linha.unidades,
                      estado: linha.estado, lote_id: null };
    if (q.existeLote.get(linha.chave)) atualizados++;
    else if (linha.plu && q.naLista.get(linha.plu, linha.caducidad)) {
      ignorados++; q.linha.run(registo); continue;           // fica registada, sem item na lista
    } else novos++;
    q.inserirLote.run(linha);
    registo.lote_id = q.existeLote.get(linha.chave).id;
    q.linha.run(registo);
  }
  // retirados na revisão antes de importar (por exemplo, carne que se vende logo):
  // ficam no histórico do albarán, sem item na lista e sem cobrir nada (lote_id 0)
  for (const it of excluidos)
    q.linha.run({ albaran: cab.albaran || null, plu: it.plu || null, produto: it.produto, lote: it.lote || null,
                  caducidad: it.caducidad || null, cajas: it.cajas == null ? null : String(it.cajas),
                  unidades: it.unidades == null ? null : String(it.unidades),
                  estado: it.estado === 'incidencia' ? 'incidencia' : 'ok', lote_id: 0 });
  q.relatorio.run({ albaran: cab.albaran || null, proveedor: cab.proveedor || null,
                    fecha: cab.fecha || null, ficheiro: ficheiro || null, importado_em: agora,
                    importado_por: por || null });
  return { novos, atualizados, ignorados, retirados: excluidos.length };
});

/** Um lote incluído à mão (botão +). d.plu já tem de existir em produtos. */
const incluirManual = db.transaction(d => {
  const agora = new Date().toISOString();
  if (d.ean) q.ligarEan.run(d.ean, d.plu, agora, d.por);
  const r = q.inserirManual.run({
    // único por inclusão: o mesmo produto pode entrar duas vezes de propósito
    chave: `manual|${d.plu}|${d.lote || ''}|${d.caducidad || ''}|${agora}|${Math.random().toString(36).slice(2, 8)}`,
    plu: d.plu, produto: d.produto, lote: d.lote, caducidad: d.caducidad,
    cajas: d.cajas, unidades: d.unidades, importado_em: agora, incluido_por: d.por });
  return r.lastInsertRowid;
});

/** Apagar uma categoria deixa os produtos dela sem categoria, não os apaga. */
const apagarCategoria = db.transaction(id => {
  const n = q.soltarCategoria.run(id).changes;
  q.apagarCategoria.run(id);
  return n;
});

/** Junta um produto criado à mão (sem PLU) ao produto com o PLU verdadeiro:
    EAN, lotes, categoria e foto passam para o PLU, e o manual desaparece.
    Se o PLU ainda não existe na base, é criado com o nome do manual.
    Devolve o que é preciso fazer aos ficheiros de foto depois do commit. */
const fundirProduto = db.transaction((de, para) => {
  const a = q.umProduto.get(de);
  if (!q.umProduto.get(para)) q.produto.run(para, a.nome);
  const b = q.umProduto.get(para);
  db.prepare(`UPDATE eans SET plu = ? WHERE plu = ?`).run(para, de);
  db.prepare(`UPDATE lotes SET plu = ?, produto = ? WHERE plu = ?`).run(para, b.nome, de);
  if (b.categoria_id == null && a.categoria_id != null) q.classificar.run(a.categoria_id, para);
  let foto = null;
  if (a.foto && !b.foto) {                    // a foto do manual passa a ser a do PLU
    const novo = para + a.foto.slice(a.foto.lastIndexOf('.'));
    q.porFoto.run(novo, a.foto_em, a.foto_por, para);
    foto = { mover: a.foto, para: novo };
  } else if (a.foto) foto = { apagar: a.foto }; // o PLU já tinha foto: fica a dele
  db.prepare(`DELETE FROM produtos WHERE plu = ?`).run(de);
  return { nome: b.nome, foto };
});

/** Apaga um albarán (por exemplo, erro de conferência). Cada item dele que
    também veio noutro albarán (lá foi ignorado por já estar na lista) passa
    para esse outro, com o estado, a categoria e o comentário que tinha; os
    outros são apagados. Devolve { apagados, passados }. */
const apagarRelatorio = db.transaction(albaran => {
  let apagados = 0, passados = 0;
  for (const l of q.lotesDoAlb.all(albaran)) {
    // se a validade foi corrigida à mão, o outro albarán trouxe a original
    const c = l.plu ? q.cobertura.get(albaran, l.plu, l.caducidad_em ? l.caducidad_original : l.caducidad) : null;
    if (!c) { q.apagarLote.run(l.id); apagados++; continue; }
    let chave = [c.albaran, c.plu || '', c.lote || ''].join('|');
    if (q.existeLote.get(chave)) chave += `|${c.caducidad || ''}|${c.id}`;
    q.passarLote.run({ id: l.id, albaran: c.albaran, chave, produto: c.produto, lote: c.lote, cajas: c.cajas,
                       unidades: c.unidades, estado: c.estado || 'ok', importado_em: c.importado_em });
    q.linhaDoLote.run(l.id, c.id);
    passados++;
  }
  q.apagarLinhas.run(albaran);
  q.apagarRel.run(albaran);
  return { apagados, passados };
});

/** Eliminar um produto da base (cadastro errado; só administrador). Saem o
    produto, os seus EAN e os itens que ainda estão na lista; o histórico
    de vendidos fica. Devolve { foto, lotes } (a foto apaga-se depois). */
const eliminarProduto = db.transaction(plu => {
  const p = q.umProduto.get(plu);
  if (!p) return null;
  let lotes = 0;
  for (const { id } of db.prepare(`SELECT id FROM lotes WHERE plu = ? AND vendido_em IS NULL`).all(plu)) {
    q.apagarLote.run(id); q.linhaEliminada.run(id); lotes++;
  }
  db.prepare(`DELETE FROM eans WHERE plu = ?`).run(plu);
  db.prepare(`DELETE FROM produtos WHERE plu = ?`).run(plu);
  return { foto: p.foto, lotes };
});

/** Eliminar um item da lista (só administrador). */
const eliminarLote = db.transaction(id => {
  const n = q.apagarLote.run(id).changes;
  if (n) q.linhaEliminada.run(id);
  return n;
});

module.exports = { db, q, importar, eliminarLote, eliminarProduto, incluirManual, apagarRelatorio, apagarCategoria, fundirProduto, DIR, FOTOS, AVATARES };
