// Servidor de lutas do Viveiro de Aves: lista quem está online, entrega desafios e decide as lutas.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const jogadores = new Map(); // id -> { ws, nome, lider }
const desafios = new Map();  // id -> { de, para, aveA, criado }

const server = http.createServer((req, res) => {
  if (req.url === '/saude') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const arq = path.join(__dirname, 'index.html');
  if (req.url === '/' && fs.existsSync(arq)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return fs.createReadStream(arq).pipe(res); }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Servidor de lutas do Viveiro de Aves');
});
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

const txt = (s, n) => String(s ?? '').replace(/[<>]/g, '').slice(0, n);
const num = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
function enviar(id, msg) { const j = jogadores.get(id); if (j && j.ws.readyState === 1) j.ws.send(JSON.stringify(msg)); }
function limparAve(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    uid: txt(a.uid, 20), esp: txt(a.esp, 20), cor: txt(a.cor, 20), nome: txt(a.nome, 20), sexo: a.sexo === 'M' ? 'M' : 'F',
    cresc: num(a.cresc, 0, 100), genes: num(a.genes, 0.5, 1.5), cuidado: num(a.cuidado, 0.5, 1.5),
    vida: num(a.vida, 1, 400), forca: num(a.forca, 1, 400), tam: num(a.tam, 1, 400), poder: num(a.poder, 1, 2000)
  };
}
function lista() {
  const l = [...jogadores.entries()].filter(([, j]) => j.nome).map(([id, j]) => ({ id, nome: j.nome, lider: j.lider }));
  for (const id of jogadores.keys()) enviar(id, { t: 'lista', jogadores: l });
}

// Luta por turnos: cada golpe tira força × (0,8 a 1,2) de vida; aves menores desviam mais.
function lutar(A, B) {
  const hp = { a: A.vida, b: B.vida }, log = [];
  const desvio = (atk, def) => Math.min(0.35, Math.max(0.03, 0.12 + (atk.tam - def.tam) / 400));
  let vez = Math.random() < 0.5 ? 'a' : 'b';
  for (let i = 0; i < 40 && hp.a > 0 && hp.b > 0; i++) {
    const atk = vez === 'a' ? A : B, def = vez === 'a' ? B : A, alvo = vez === 'a' ? 'b' : 'a';
    if (Math.random() < desvio(atk, def)) log.push({ q: vez, dano: 0 });
    else {
      const critico = Math.random() < 0.1;
      const dano = Math.max(1, Math.round(atk.forca * (0.8 + Math.random() * 0.4) * (critico ? 1.6 : 1)));
      hp[alvo] = Math.max(0, hp[alvo] - dano);
      log.push({ q: vez, dano, critico });
    }
    vez = alvo;
  }
  const vencedor = hp.a <= 0 ? 'b' : hp.b <= 0 ? 'a' : (hp.a / A.vida >= hp.b / B.vida ? 'a' : 'b');
  return { log, vencedor };
}

wss.on('connection', ws => {
  let meuId = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'ola') {
      meuId = txt(m.id, 24); if (!meuId) return;
      const antigo = jogadores.get(meuId); if (antigo && antigo.ws !== ws) try { antigo.ws.close(); } catch {}
      jogadores.set(meuId, { ws, nome: txt(m.nome, 20), lider: m.lider ? { nome: txt(m.lider.nome, 20), esp: txt(m.lider.esp, 20), cor: txt(m.lider.cor, 20), poder: num(m.lider.poder, 0, 2000) } : null });
      return lista();
    }
    if (!meuId) return;
    if (m.t === 'desafio') {
      const para = txt(m.para, 24), ave = limparAve(m.ave);
      if (!ave || para === meuId || !jogadores.has(para)) return enviar(meuId, { t: 'aviso', msg: 'Esse jogador não está mais online.' });
      const id = Math.random().toString(36).slice(2, 10);
      desafios.set(id, { de: meuId, para, aveA: ave, criado: Date.now() });
      enviar(para, { t: 'desafio', id, de: meuId, nome: jogadores.get(meuId).nome, ave });
      return enviar(meuId, { t: 'enviado', id });
    }
    if (m.t === 'resposta') {
      const d = desafios.get(txt(m.id, 12)); if (!d || d.para !== meuId) return;
      desafios.delete(m.id);
      if (!m.aceito) { enviar(d.de, { t: 'recusado', id: m.id, nome: jogadores.get(meuId)?.nome }); return; }
      const aveB = limparAve(m.ave); if (!aveB) return;
      if (!jogadores.has(d.de)) return enviar(meuId, { t: 'aviso', msg: 'O desafiante saiu do jogo.' });
      const r = lutar(d.aveA, aveB);
      const msg = { t: 'luta', id: m.id, a: d.aveA, b: aveB, nomeA: jogadores.get(d.de).nome, nomeB: jogadores.get(meuId).nome, log: r.log, vencedor: r.vencedor };
      enviar(d.de, { ...msg, eu: 'a' }); enviar(meuId, { ...msg, eu: 'b' });
    }
    if (m.t === 'doar') {
      const para = txt(m.para, 24), valor = Math.floor(num(m.valor, 0, 1e9));
      if (valor < 1) return;
      if (para === meuId || !jogadores.has(para)) return enviar(meuId, { t: 'doacaoFalhou', valor, msg: 'Esse jogador não está mais online. Suas moedas voltaram.' });
      enviar(para, { t: 'doacao', de: jogadores.get(meuId).nome, valor });
      return enviar(meuId, { t: 'doado', valor, nome: jogadores.get(para).nome });
    }
    if (m.t === 'cancelar') { const d = desafios.get(txt(m.id, 12)); if (d && d.de === meuId) { desafios.delete(m.id); enviar(d.para, { t: 'cancelado', id: m.id }); } }
  });
  ws.on('close', () => {
    if (meuId && jogadores.get(meuId)?.ws === ws) {
      jogadores.delete(meuId);
      for (const [id, d] of desafios) if (d.de === meuId || d.para === meuId) { desafios.delete(id); enviar(d.de === meuId ? d.para : d.de, { t: 'cancelado', id }); }
      lista();
    }
  });
});

// Desafios sem resposta expiram em 60 s; ping mantém conexões vivas.
setInterval(() => {
  for (const [id, d] of desafios) if (Date.now() - d.criado > 60000) { desafios.delete(id); enviar(d.de, { t: 'expirou', id }); enviar(d.para, { t: 'cancelado', id }); }
  for (const j of jogadores.values()) if (j.ws.readyState === 1) j.ws.ping();
}, 15000);

server.listen(PORT, () => console.log('Servidor de lutas na porta ' + PORT));
