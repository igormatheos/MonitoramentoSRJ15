const SUPABASE_URL = "https://ntfzklmztvqvzmhgfkex.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_jnUnVfOJlHi18NwMPND7aQ_BZ5Ei_4M";
const DEFAULT_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vR2_POOv16BSoK5vzw28ooMo0gfamIUvMuVCoADN5eXXPUNVXm_WD6MFJv1Df2ulxqNT1s4OwZBEQQc/pub?gid=521732410&single=true&output=csv";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let currentUser = null;
let currentProfile = null;
let state = { rotas: [], pacotes: [], historico: [], tratativas: [], cobrancas: [], transportadoras: [], parametros: {} };
let syncIntervalId = null;
let cobrancaAtualModal = null;

document.addEventListener("DOMContentLoaded", async () => {
  iniciarRelogio();
  configurarEventosUI();
  document.getElementById("filtroData").value = obterDataHojeISO();
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session) await carregarSessaoUsuario(session.user);
});

function iniciarRelogio() {
  const atualizar = () => {
    const a = new Date();
    document.getElementById("relogioHora").innerText = a.toLocaleTimeString("pt-BR");
    document.getElementById("relogioData").innerText = a.toLocaleDateString("pt-BR");
  };
  atualizar();
  setInterval(atualizar, 1000);
}

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const errEl = document.getElementById("loginError");
  errEl.classList.add("hidden");
  const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
  if (error) {
    errEl.innerText = "Falha no login: " + error.message;
    errEl.classList.remove("hidden");
    return;
  }
  await carregarSessaoUsuario(data.user);
});
async function carregarSessaoUsuario(user) {
  currentUser = user;
  const { data: perfil, error } = await supabaseClient.from("perfis_usuarios").select("*").eq("id", user.id).single();
  if (error || !perfil) { alert("Usuario sem perfil vinculado."); await supabaseClient.auth.signOut(); return; }
  currentProfile = perfil;
  document.getElementById("loginScreen").classList.add("hidden");
  document.getElementById("appContainer").classList.remove("hidden");
  const isAdmin = perfil.role === "admin_srj15";
  document.getElementById("userRoleBadge").innerText = isAdmin ? "GESTAO SRJ15 (" + perfil.nome_completo + ")" : perfil.transportadora_nome.toUpperCase() + " (" + perfil.nome_completo + ")";
  document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !isAdmin));
  if (!isAdmin) { document.getElementById("grupoFiltroTransp").classList.add("hidden"); document.getElementById("syncStatusBar").innerText = "Acesso isolado: " + perfil.transportadora_nome; }
  await carregarTodosDados();
  if (isAdmin) {
    // sincronizarBaseTesteCSV desativado
    if (syncIntervalId) clearInterval(syncIntervalId);
    // interval desativado
  }
}

document.getElementById("btnSair").addEventListener("click", async () => { if (syncIntervalId) clearInterval(syncIntervalId); await supabaseClient.auth.signOut(); location.reload(); });
function quebrarLinhasTexto(t) { return t.split(String.fromCharCode(10)).map(l => l.replace(String.fromCharCode(13), "")); }
function dividirLinhaCsv(linha) {
  const res = []; let cur = ""; let inQ = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i];
    if (ch === '"') inQ = !inQ; else if (ch === "," && !inQ) { res.push(cur.trim()); cur = ""; } else cur += ch;
  }
  res.push(cur.trim()); return res;
}
async function sincronizarBaseTesteCSV() {
  if (currentProfile?.role !== "admin_srj15") return;
  const statusEl = document.getElementById("syncStatusBar");
  statusEl.innerText = "Sincronizando Base Teste...";
  try {
    const csvUrl = state.parametros.CSV_URL || DEFAULT_CSV_URL;
    const resp = await fetch(csvUrl + "&_t=" + Date.now());
    if (!resp.ok) throw new Error("Nao foi possivel ler o CSV.");
    const pacotesPlanilha = parsearCsvBaseTeste(await resp.text(), obterDataHojeISO());
    const mapEx = {};
    state.pacotes.forEach(p => { mapEx[p.id_pacote] = p; });
    const novos = [];
    const hist = [];
    pacotesPlanilha.forEach(p => {
      if (!mapEx[p.id_pacote]) {
        novos.push({ id_pacote: p.id_pacote, data_ocorrencia: p.data_ocorrencia, rota: p.rota, ordem: "-", motivo: p.motivo, motorista: p.motorista, placa: p.placa, transportadora: p.transportadora, situacao: "Nova falha" });
        hist.push({ id_pacote: p.id_pacote, rota: p.rota, transportadora: p.transportadora, evento: "Nova falha identificada", situacao_anterior: "-", situacao_nova: "Nova falha", funcionario_responsavel: "Sync Automatico", observacoes: "Motivo: " + p.motivo });
      }
    });
    if (novos.length > 0) {
      await supabaseClient.from("pacotes").upsert(novos, { onConflict: "id_pacote" });
      await supabaseClient.from("historico").insert(hist);
      await carregarTodosDados();
    }
    statusEl.innerText = "Sincronizado (" + new Date().toLocaleTimeString("pt-BR") + ") | Base Teste: " + pacotesPlanilha.length + " registros (+" + novos.length + " novos)";
  } catch (err) {
    statusEl.innerText = "Base Teste: " + err.message + " (Funciona no GitHub Pages)";
  }
}

function parsearCsvBaseTeste(csv, dataHojeISO) {
  const linhas = quebrarLinhasTexto(csv).filter(l => l.trim().length > 0);
  const mapaUnico = new Map();
  for (let i = 1; i < linhas.length; i++) {
    const cols = dividirLinhaCsv(linhas[i]);
    if (cols.length < 7) continue;
    const idPacote = (cols[2] || "").replace("#", "").trim();
    if (!idPacote || isNaN(Number(idPacote))) continue;
    const rotaCurta = (cols[1] || "").includes("·") ? cols[1].split("·")[0].trim() : (cols[1] || "");
    const pD = (cols[0] || "").split("/");
    const dataISO = pD.length === 3 ? pD[2] + "-" + pD[1].padStart(2, "0") + "-" + pD[0].padStart(2, "0") : dataHojeISO;
    mapaUnico.set(idPacote, { id_pacote: idPacote, data_ocorrencia: dataISO, rota: rotaCurta, placa: cols[3] || "", motorista: cols[4] || "", transportadora: normalizarTransportadora(cols[5] || ""), motivo: cols[6] || "" });
  }
  return Array.from(mapaUnico.values());
}
document.getElementById("btnProcessarColagem").addEventListener("click", async () => {
  const texto = document.getElementById("textoColadoLogistics").value;
  if (!texto.trim()) return;
  const hojeISO = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const linhas = quebrarLinhasTexto(texto).map(l => l.trim()).filter(Boolean);
  const indicesRotas = [];
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i].toLowerCase();
    if (linhas[i].includes("· #") || l === "rota não planejada" || l === "rota nao planejada") indicesRotas.push(i);
  }
  const mapaRotas = new Map();
  let contAmb = 0;
  for (let k = 0; k < indicesRotas.length; k++) {
    const inicio = indicesRotas[k];
    const fim = k + 1 < indicesRotas.length ? indicesRotas[k + 1] : linhas.length;
    const blocoLinhas = linhas.slice(inicio, fim);
    const blocoTexto = blocoLinhas.join(" | ");
    const linhaTitulo = blocoLinhas[0];
    const isAmb = linhaTitulo.toLowerCase().includes("planejada") || !linhaTitulo.includes("· #");

    let transpBruta = ""; let placa = "";
    const idxPonto = blocoLinhas.findIndex((l, idx) => idx > 0 && idx < 6 && l === "·");
    if (idxPonto > 0) { transpBruta = blocoLinhas[idxPonto - 1] || ""; placa = blocoLinhas[idxPonto + 1] || ""; }
    else if (blocoLinhas[1] && blocoLinhas[1].includes("·")) { const pT = blocoLinhas[1].split("·").map(s => s.trim()); transpBruta = pT[0] || ""; placa = pT[1] || ""; }
    const transportadora = normalizarTransportadora(transpBruta);

    let rotaCodigo = ""; let ciclo = "";
    if (isAmb) { contAmb++; rotaCodigo = "AMB_" + (placa || contAmb); ciclo = "AMBULANCIA"; }
    else { rotaCodigo = linhaTitulo.split("· #")[0].trim().toUpperCase(); ciclo = rotaCodigo.includes("_") ? rotaCodigo.split("_")[1] : ""; }

    let motorista = "";
    const idxSrj = blocoLinhas.findIndex(l => l.startsWith("SRJ15"));
    if (idxSrj !== -1) {
      for (let j = idxSrj + 1; j < Math.min(blocoLinhas.length, idxSrj + 5); j++) {
        const cand = blocoLinhas[j];
        if (cand !== "·" && cand !== "AM1" && cand !== "PM1" && cand !== "MLP") { motorista = cand; break; }
      }
    }

    const linhaResumo = blocoLinhas.find(l => l.includes("pendente") && l.includes("bem-sucedido")) || blocoTexto;
    const pend = extrairNumeroAntesDe(linhaResumo, "pendente");
    const fal = extrairNumeroAntesDe(linhaResumo, "com falha");
    const ent = extrairNumeroAntesDe(linhaResumo, "bem-sucedido");
    const total = pend + fal + ent;
    const ds = total > 0 ? Number(((ent / total) * 100).toFixed(2)) : 0;

    const ozhMin = extrairHorarioBloco(blocoLinhas, "OZH");
    const orhMin = extrairHorarioBloco(blocoLinhas, "ORH");
    const stemOutMin = (orhMin > 0 && ozhMin > 0 && orhMin >= ozhMin) ? (orhMin - ozhMin) : 0;
    const situacaoOp = (blocoTexto.toLowerCase().includes("finalizada") || blocoTexto.toLowerCase().includes("conclu")) ? "Finalizada" : "Em andamento";

    mapaRotas.set(rotaCodigo, {
      data_leitura: hojeISO, base: "SRJ15", rota: rotaCodigo, ciclo, transportadora, motorista, placa,
      total_pacotes: total, entregues: ent, pendentes: pend, falhas: fal, ds_rota: ds,
      situacao_operacional: situacaoOp, ozh_min: ozhMin, orh_min: orhMin, stem_out_min: stemOutMin,
      is_ambulancia: isAmb, ultima_atualizacao: new Date().toISOString()
    });
  }
  const rotasExtraidas = Array.from(mapaRotas.values());
  if (rotasExtraidas.length === 0) { alert("Nenhuma rota identificada."); return; }
  const { error } = await supabaseClient.from("rotas").upsert(rotasExtraidas, { onConflict: "data_leitura,base,rota" });
  if (error) { alert("Erro ao salvar rotas: " + error.message); return; }
  fecharModal("modalColarRotas");
  document.getElementById("textoColadoLogistics").value = "";
  await carregarTodosDados();
  const qtdAmb = rotasExtraidas.filter(r => r.is_ambulancia).length;
  alert("Sucesso! " + rotasExtraidas.length + " rotas processadas (" + qtdAmb + " Ambulancia).");
});

function extrairNumeroAntesDe(texto, palavra) {
  const idx = texto.toLowerCase().indexOf(palavra.toLowerCase());
  if (idx === -1) return 0;
  const partes = texto.slice(Math.max(0, idx - 12), idx).replace(",", " ").trim().split(" ").filter(Boolean);
  const num = parseInt(partes[partes.length - 1], 10);
  return isNaN(num) ? 0 : num;
}

function extrairHorarioBloco(linhas, label) {
  const idx = linhas.findIndex(l => l.toUpperCase() === label);
  if (idx === -1) return 0;
  for (let i = idx + 1; i < Math.min(linhas.length, idx + 6); i++) {
    const l = linhas[i].replace("h", "").trim();
    if (l.includes(":") && l.length <= 5) {
      const p = l.split(":");
      if (!isNaN(parseInt(p[0], 10)) && !isNaN(parseInt(p[1], 10))) return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
    }
  }
  return 0;
}
async function carregarTodosDados() {
  const [resRotas, resPacotes, resHist, resTrat, resCobr, resTransp, resParam] = await Promise.all([
    supabaseClient.from("rotas").select("*").order("falhas", { ascending: false }),
    supabaseClient.from("pacotes").select("*").order("atualizado_em", { ascending: false }),
    supabaseClient.from("historico").select("*").order("data_hora", { ascending: false }).limit(300),
    supabaseClient.from("tratativas").select("*").order("data_hora_registro", { ascending: false }),
    supabaseClient.from("cobrancas").select("*").order("data_hora", { ascending: false }).limit(100),
    supabaseClient.from("transportadoras").select("*").order("nome"),
    supabaseClient.from("parametros").select("*")
  ]);
  state.rotas = resRotas.data || []; state.pacotes = resPacotes.data || []; state.historico = resHist.data || [];
  state.tratativas = resTrat.data || []; state.cobrancas = resCobr.data || []; state.transportadoras = resTransp.data || [];
  (resParam.data || []).forEach(p => { state.parametros[p.chave] = p.valor; });
  popularSelectsTransportadoras(); renderizarTudo();
}

let sortTransp = { campo: "ds", direcao: "asc" };

function popularSelectsTransportadoras() {
  const selFiltro = document.getElementById("filtroTransportadora");
  const selCad = document.getElementById("cadTransportadora");
  const valorAtual = selFiltro.value;
  const setNomes = new Set([
    ...state.transportadoras.map(t => t.nome),
    ...state.rotas.map(r => r.transportadora),
    ...state.pacotes.map(p => p.transportadora)
  ]);
  const listaNomes = Array.from(setNomes)
    .filter(n => n && n !== "Nao identificada").sort();

  selFiltro.innerHTML = '<option value="">Todas as transportadoras</option>';
  selCad.innerHTML = "";
  listaNomes.forEach(nome => {
    selFiltro.innerHTML += '<option value="' + nome + '">' + nome + '</option>';
    selCad.innerHTML += '<option value="' + nome + '">' + nome + '</option>';
  });
  selFiltro.value = valorAtual;

  const justs = (state.parametros.JUSTIFICATIVAS_NAO_REVERTIDO ||
    "Cliente nao localizado|Cliente recusou|Endereco incorreto|Area de risco|Prazo expirado|Outro motivo").split("|");
  document.getElementById("tratJustificativa").innerHTML =
    justs.map(j => '<option value="' + j.trim() + '">' + j.trim() + '</option>').join("");
}

function obterDadosFiltrados() {
  const dataF = document.getElementById("filtroData").value;
  const cicloF = document.getElementById("filtroCiclo").value;
  const transpF = document.getElementById("filtroTransportadora").value;
  const sitF = document.getElementById("filtroSituacao").value;
  const buscaF = document.getElementById("filtroBusca").value.trim().toLowerCase();
  const rotasFiltradas = state.rotas.filter(r =>
    (!dataF || r.data_leitura === dataF) &&
    (!cicloF || r.rota.includes(cicloF)) &&
    (!transpF || r.transportadora === transpF) &&
    (!buscaF || (r.rota + " " + r.motorista + " " + r.placa + " " + r.transportadora).toLowerCase().includes(buscaF))
  );
  const pacotesFiltrados = state.pacotes.filter(p =>
    (!dataF || p.data_ocorrencia === dataF) &&
    (!cicloF || p.rota.includes(cicloF)) &&
    (!transpF || p.transportadora === transpF) &&
    (!sitF || p.situacao === sitF) &&
    (!buscaF || (p.id_pacote + " " + p.rota + " " + p.motorista + " " + p.placa + " " + p.motivo).toLowerCase().includes(buscaF))
  );
  return { rotasFiltradas, pacotesFiltrados };
}

function renderizarTudo() {
  const { rotasFiltradas, pacotesFiltrados } = obterDadosFiltrados();
  renderizarKPIs(rotasFiltradas, pacotesFiltrados);
  renderizarTabelaTransportadoras(rotasFiltradas, pacotesFiltrados);
  renderizarGridRotas(rotasFiltradas, pacotesFiltrados);
  renderizarTabelaPacotes(pacotesFiltrados);
  renderizarCentralCobrancas(rotasFiltradas, pacotesFiltrados);
  renderizarAprovacoesPendentes();
  renderizarHistorico();
}
function renderizarKPIs(rotas, pacotes) {
  const totalPacotes = rotas.reduce((acc, r) => acc + (r.total_pacotes || 0), 0);
  const entregues = rotas.reduce((acc, r) => acc + (r.entregues || 0), 0);
  const pendentes = rotas.reduce((acc, r) => acc + (r.pendentes || 0), 0);
  const falhasRotas = rotas.reduce((acc, r) => acc + (r.falhas || 0), 0);
  const revertidos = pacotes.filter(p => p.situacao === "Revertido").length;
  const naoRevertidos = pacotes.filter(p => p.situacao === "Não Revertido").length;
  const novasFalhas = pacotes.filter(p => p.situacao === "Nova falha").length;
  const aguardandoRet = pacotes.filter(p => p.situacao === "Aguardando retorno").length;
  const emTratativa = pacotes.filter(p => p.situacao === "Em tratativa").length;
  const revAlinhada = pacotes.filter(p => p.situacao === "Reversão alinhada").length;
  const pendAprov = state.tratativas.filter(
    t => t.situacao_aprovacao === "Aguardando aprovação"
  ).length;
  document.getElementById("badgePendentesAprov").innerText = pendAprov;

  const baseCalc = totalPacotes > 0 ? totalPacotes : pacotes.length;
  const entreguesEfetivos = entregues + revertidos;
  const possiveisEntregues = entreguesEfetivos + pendentes;
  const dsReal = baseCalc > 0 ? ((entreguesEfetivos / baseCalc) * 100) : 0;
  const dsPossivel = baseCalc > 0 ? ((possiveisEntregues / baseCalc) * 100) : 0;

  document.getElementById("kpiDsReal").innerText = dsReal.toFixed(2).replace(".", ",") + "%";
  document.getElementById("kpiDsSub").innerText = entreguesEfetivos + " de " + baseCalc + " pacotes";
  document.getElementById("barDsReal").style.width = Math.min(100, dsReal) + "%";

  const elDsPoss = document.getElementById("kpiDsPossivel");
  elDsPoss.innerText = dsPossivel.toFixed(2).replace(".", ",") + "%";
  if (elDsPoss.nextElementSibling) {
    elDsPoss.nextElementSibling.innerText =
      "Se entregar " + pendentes + " pendentes (" + possiveisEntregues + "/" + baseCalc + ")";
  }

  const qtdAmb = rotas.filter(r => r.is_ambulancia).length;
  document.getElementById("kpiTotalRotas").innerText = rotas.length;
  document.getElementById("kpiRotasFalhaSub").innerText =
    rotas.filter(r => r.falhas > 0).length + " com falha • " + qtdAmb + " Ambulancia";

  const rotasStem = rotas.filter(r => (r.stem_out_min || 0) > 0);
  const mediaStem = rotasStem.length > 0
    ? Math.round(rotasStem.reduce((acc, r) => acc + r.stem_out_min, 0) / rotasStem.length) : 0;
  const finAbaixoMeta = rotas.filter(
    r => r.situacao_operacional === "Finalizada" && (r.orh_min || 0) > 0 && r.orh_min < 520
  ).length;
  document.getElementById("kpiStemOutMedio").innerText = formatarMinutosHHMM(mediaStem);
  document.getElementById("kpiOrhMetaSub").innerText =
    finAbaixoMeta + " de " + rotas.filter(r => r.situacao_operacional === "Finalizada").length +
    " fin. < 08:40h";

  document.getElementById("kpiEntregues").innerText = entreguesEfetivos;
  document.getElementById("kpiPendentes").innerText = pendentes;
  document.getElementById("kpiTotalPacotesSub").innerText = "Total: " + baseCalc + " pacotes";
  document.getElementById("kpiTotalFalhas").innerText = Math.max(falhasRotas, pacotes.length);
  document.getElementById("kpiNovasFalhasSub").innerText = novasFalhas + " novas falhas";
  document.getElementById("kpiEmTratativa").innerText = emTratativa;
  document.getElementById("kpiRevAlinhada").innerText = revAlinhada;
  document.getElementById("kpiAguardandoRetSub").innerText = aguardandoRet + " aguardando retorno";
  document.getElementById("kpiRevertidos").innerText = revertidos;
  document.getElementById("kpiNaoRevertidos").innerText = naoRevertidos;
  document.getElementById("kpiAguardAprovSub").innerText = pendAprov + " aguardando aprovacao";
}
function garantirControleOrdenacaoTransp() {
  const tabela = document.getElementById("tabelaTransportadoras");
  if (!tabela || document.getElementById("selectOrdemTransp")) return;
  const card = tabela.closest(".card") || tabela.parentElement;
  const titulo = card ? card.querySelector("h2, h3, .card-title") : null;
  const barra = document.createElement("div");
  barra.style.cssText = "display:flex;gap:8px;align-items:center;margin:8px 0 12px;";
  barra.innerHTML =
    '<label style="font-size:12px;font-weight:600;color:#475569;">ORDENAR RANKING:</label>' +
    '<select id="selectOrdemTransp" style="padding:6px 10px;border-radius:6px;border:1px solid #cbd5e1;font-size:13px;">' +
    '<option value="ds_asc">DS Real: Crescente (Menor -> Maior)</option>' +
    '<option value="ds_desc">DS Real: Decrescente (Maior -> Menor)</option>' +
    '<option value="fal_desc">Falhas: Decrescente (Maior -> Menor)</option>' +
    '<option value="fal_asc">Falhas: Crescente (Menor -> Maior)</option>' +
    '<option value="pend_desc">Pendentes: Decrescente (Maior -> Menor)</option>' +
    '<option value="totalPac_desc">Pacotes: Decrescente (Maior -> Menor)</option>' +
    '<option value="nome_asc">Transportadora: A -> Z</option>' +
    '</select>';
  if (titulo && titulo.parentNode) titulo.parentNode.insertBefore(barra, titulo.nextSibling);
  else tabela.parentNode.insertBefore(barra, tabela);

  document.getElementById("selectOrdemTransp").addEventListener("change", (e) => {
    const [campo, direcao] = e.target.value.split("_");
    sortTransp = { campo, direcao };
    renderizarTudo();
  });
}

window.ordenarTranspPor = (campo) => {
  if (sortTransp.campo === campo) {
    sortTransp.direcao = sortTransp.direcao === "asc" ? "desc" : "asc";
  } else {
    sortTransp = { campo, direcao: campo === "ds" ? "asc" : "desc" };
  }
  const sel = document.getElementById("selectOrdemTransp");
  if (sel) sel.value = sortTransp.campo + "_" + sortTransp.direcao;
  renderizarTudo();
};
function renderizarTabelaTransportadoras(rotas, pacotes) {
  garantirControleOrdenacaoTransp();
  const tabela = document.getElementById("tabelaTransportadoras");
  const ths = tabela.querySelectorAll("thead th");
  const cols = [
    ["TRANSPORTADORA", "nome"], ["ROTAS", "qtdRotas"], ["PACOTES", "totalPac"],
    ["ENTREGUES", "ent"], ["PENDENTES", "pend"], ["FALHAS", "fal"],
    ["% FALHA", "percFalha"], ["REVERTIDOS", "rev"], ["NAO REV.", "naoRev"],
    ["% REVERSAO", "percRev"], ["DS REAL", "ds"]
  ];
  cols.forEach(([label, campo], i) => {
    if (!ths[i]) return;
    const seta = sortTransp.campo === campo
      ? (sortTransp.direcao === "asc" ? " ▲" : " ▼") : "";
    ths[i].style.cursor = "pointer";
    ths[i].onclick = () => ordenarTranspPor(campo);
    ths[i].innerText = label + seta;
  });

  const nomes = new Set([
    ...rotas.map(r => r.transportadora), ...pacotes.map(p => p.transportadora)
  ]);
  const linhas = Array.from(nomes).map(nome => {
    const rT = rotas.filter(r => r.transportadora === nome);
    const pT = pacotes.filter(p => p.transportadora === nome);
    const totalPac = rT.reduce((s, r) => s + (r.total_pacotes || 0), 0);
    const ent = rT.reduce((s, r) => s + (r.entregues || 0), 0);
    const pend = rT.reduce((s, r) => s + (r.pendentes || 0), 0);
    const fal = Math.max(rT.reduce((s, r) => s + (r.falhas || 0), 0), pT.length);
    const rev = pT.filter(p => p.situacao === "Revertido").length;
    const naoRev = pT.filter(p => p.situacao === "Não Revertido").length;
    const percFalha = totalPac > 0 ? Number(((fal / totalPac) * 100).toFixed(1)) : 0;
    const percRev = pT.length > 0 ? Number(((rev / pT.length) * 100).toFixed(1)) : 0;
    const ds = totalPac > 0 ? Number((((ent + rev) / totalPac) * 100).toFixed(1)) : -1;
    return { nome, qtdRotas: rT.length, totalPac, ent, pend, fal, percFalha, rev, naoRev, percRev, ds };
  });

  const mult = sortTransp.direcao === "asc" ? 1 : -1;
  linhas.sort((a, b) => {
    if (sortTransp.campo === "nome") return a.nome.localeCompare(b.nome) * mult;
    return ((a[sortTransp.campo] ?? 0) - (b[sortTransp.campo] ?? 0)) * mult;
  });

  tabela.querySelector("tbody").innerHTML = linhas.map(l =>
    '<tr><td><strong>' + l.nome + '</strong></td>' +
    '<td>' + l.qtdRotas + '</td><td>' + l.totalPac + '</td>' +
    '<td class="text-green">' + l.ent + '</td><td>' + l.pend + '</td>' +
    '<td class="text-red"><strong>' + l.fal + '</strong></td>' +
    '<td>' + l.percFalha.toFixed(1) + '%</td>' +
    '<td class="text-green">' + l.rev + '</td><td>' + l.naoRev + '</td>' +
    '<td>' + l.percRev.toFixed(1) + '%</td>' +
    '<td><strong>' + (l.ds >= 0 ? l.ds.toFixed(1) + '%' : '-') + '</strong></td>' +
    '<td><button class="btn btn-light btn-sm" onclick="focarTransportadora(\'' +
    l.nome + '\')">Focar</button></td></tr>'
  ).join("") || '<tr><td colspan="12" class="text-muted">Nenhum dado.</td></tr>';
}
function renderizarGridRotas(rotas, pacotes) {
  const tbody = document.querySelector("#tabelaRotas tbody");
  let lista = rotas;
  if (lista.length === 0 && pacotes.length > 0) {
    const mapR = new Map();
    pacotes.forEach(p => {
      if (!mapR.has(p.rota)) {
        mapR.set(p.rota, {
          rota: p.rota, transportadora: p.transportadora, motorista: p.motorista,
          placa: p.placa, entregues: 0, pendentes: 0, falhas: 0, ds_rota: 0,
          situacao_operacional: "Via Base Teste", ozh_min: 0, orh_min: 0,
          stem_out_min: 0, is_ambulancia: false
        });
      }
      mapR.get(p.rota).falhas++;
    });
    lista = Array.from(mapR.values());
  }
  tbody.innerHTML = lista.map((r, idx) => {
    const pacs = pacotes.filter(p => p.rota === r.rota);
    const orhOk = r.situacao_operacional === "Finalizada" && r.orh_min > 0 && r.orh_min < 520;
    const tempos = (r.ozh_min || r.orh_min)
      ? '<small>OZH: <b>' + formatarMinutosHHMM(r.ozh_min) + '</b> | ORH: <b class="' +
        (orhOk ? 'text-green' : '') + '">' + formatarMinutosHHMM(r.orh_min) +
        '</b><br>Stem: <span class="text-amber">' + formatarMinutosHHMM(r.stem_out_min) + '</span></small>'
      : "-";
    const amb = r.is_ambulancia
      ? '<br><span class="status-pill st-aguardando" style="font-size:10px;">AMBULANCIA</span>' : '';
    const cob = pacs.length > 0
      ? '<button class="btn btn-yellow btn-sm" onclick="abrirModalCobrancaRota(\'' +
        r.rota + '\', \'' + r.transportadora + '\')">Cobrar</button>' : "-";
    const rowsP = pacs.map(p =>
      '<tr><td><strong>' + p.id_pacote + '</strong></td><td>' + p.motivo + '</td>' +
      '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
      p.id_pacote + '\')">Tratar</button></td></tr>'
    ).join("");
    const sub = pacs.length === 0 ? '<p class="text-muted">Nenhum pacote.</p>'
      : '<table class="data-table" style="margin-top:8px; background:#fff;">' +
        '<thead><tr><th>ID Pacote</th><th>Motivo</th><th>Situacao</th><th>Acao</th></tr></thead>' +
        '<tbody>' + rowsP + '</tbody></table>';
    return '<tr style="cursor:pointer;" onclick="toggleDetalhesRota(\'det_' + idx + '\')">' +
      '<td><strong>' + r.rota + '</strong>' + amb + '</td><td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '</td><td>' + (r.placa || "-") + '</td>' +
      '<td class="text-green">' + r.entregues + '</td><td>' + r.pendentes + '</td>' +
      '<td class="' + ((r.falhas > 0 || pacs.length > 0) ? 'text-red' : '') + '">' +
      '<strong>' + Math.max(r.falhas, pacs.length) + '</strong></td><td>' + tempos + '</td>' +
      '<td>' + (r.ds_rota ? r.ds_rota + "%" : "-") + '</td><td>' + r.situacao_operacional + '</td>' +
      '<td onclick="event.stopPropagation()">' + cob + '</td></tr>' +
      '<tr id="det_' + idx + '" class="expand-row hidden"><td colspan="11">' +
      '<strong>Pacotes na rota ' + r.rota + ':</strong>' + sub + '</td></tr>';
  }).join("") || '<tr><td colspan="11" class="text-muted">Nenhuma rota.</td></tr>';
}

function renderizarTabelaPacotes(pacotes) {
  const tbody = document.querySelector("#tabelaPacotes tbody");
  tbody.innerHTML = pacotes.map(p =>
    '<tr><td>' + p.data_ocorrencia + '</td>' +
    '<td><strong>' + p.rota + '</strong></td>' +
    '<td><code>' + p.id_pacote + '</code></td>' +
    '<td>' + p.motivo + '</td>' +
    '<td>' + (p.motorista || "-") + '<br><small class="text-muted">' + (p.placa || "") + '</small></td>' +
    '<td>' + p.transportadora + '</td>' +
    '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
    '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
    p.id_pacote + '\')">Atualizar</button></td></tr>'
  ).join("") || '<tr><td colspan="8" class="text-muted">Nenhum pacote.</td></tr>';
}
function renderizarCentralCobrancas(rotas, pacotes) {
  const container = document.getElementById("listaCobrancasAgrupadas");
  const abertos = pacotes.filter(p => !["Revertido", "Não Revertido"].includes(p.situacao));
  const grupos = new Map();
  abertos.forEach(p => {
    const chave = p.rota + "__" + p.transportadora;
    if (!grupos.has(chave)) {
      const infoRota = rotas.find(r => r.rota === p.rota) || {};
      grupos.set(chave, {
        rota: p.rota, transportadora: p.transportadora,
        motorista: p.motorista || infoRota.motorista || "-",
        placa: p.placa || infoRota.placa || "-",
        ds: infoRota.ds_rota ? infoRota.ds_rota + "%" : "-",
        entregues: infoRota.entregues ?? "-",
        pendentes: infoRota.pendentes ?? "-", pacotes: []
      });
    }
    grupos.get(chave).pacotes.push(p);
  });
  container.innerHTML = Array.from(grupos.values()).map(g =>
    '<div class="cobranca-card"><div>' +
    '<div style="display:flex; justify-content:space-between; margin-bottom:6px;">' +
    '<strong>' + g.transportadora + ' - ' + g.rota + '</strong>' +
    '<span class="status-pill st-nova">' + g.pacotes.length + ' falha(s)</span></div>' +
    '<pre>' + montarMensagemWhatsapp(g) + '</pre></div>' +
    '<button class="btn btn-green btn-sm" onclick="abrirModalCobrancaRota(\'' +
    g.rota + '\', \'' + g.transportadora + '\')">Copiar Report WhatsApp</button></div>'
  ).join("") || '<p class="text-muted">Nenhuma cobranca pendente.</p>';

  const tbodyHist = document.querySelector("#tabelaHistoricoCobrancas tbody");
  tbodyHist.innerHTML = state.cobrancas.map(c =>
    '<tr><td>' + new Date(c.data_hora).toLocaleString("pt-BR") + '</td>' +
    '<td><strong>' + c.transportadora + '</strong></td><td>' + c.rota + '</td>' +
    '<td>' + (c.pacotes_incluidos || []).length + ' pacotes</td><td>' + c.gerado_por + '</td>' +
    '<td><span class="status-pill st-revertido">' + c.resultado_envio + '</span></td>' +
    '<td><button class="btn btn-light btn-sm" onclick="verTextoCobranca(\'' +
    c.id + '\')">Ver</button></td></tr>'
  ).join("");
}

window.verTextoCobranca = (id) => {
  const c = state.cobrancas.find(x => x.id === id);
  if (c) alert(c.conteudo_mensagem);
};
function montarMensagemWhatsapp(g) {
  const nl = String.fromCharCode(10);
  const lista = g.pacotes.map(p => "- ID: " + p.id_pacote + " - " + p.motivo).join(nl);
  return [
    "MONITORAMENTO LAST MILE - " + g.transportadora.toUpperCase(), "",
    "Rota: " + g.rota, "Motorista: " + g.motorista,
    "Placa: " + g.placa, "DS da rota: " + g.ds,
    "Entregues: " + g.entregues + " | Pendentes: " + g.pendentes + " | Falhas: " + g.pacotes.length,
    "", "Motivos dos insucessos:", lista, "",
    "Solicitamos o posicionamento sobre a tratativa e previsao de reversao."
  ].join(nl);
}

window.abrirModalCobrancaRota = (rota, transportadora) => {
  const pacs = state.pacotes.filter(p =>
    p.rota === rota && p.transportadora === transportadora &&
    !["Revertido", "Não Revertido"].includes(p.situacao)
  );
  const infoRota = state.rotas.find(r => r.rota === rota) || {};
  cobrancaAtualModal = {
    rota, transportadora,
    motorista: pacs[0]?.motorista || infoRota.motorista || "-",
    placa: pacs[0]?.placa || infoRota.placa || "-",
    ds: infoRota.ds_rota ? infoRota.ds_rota + "%" : "-",
    entregues: infoRota.entregues ?? "-",
    pendentes: infoRota.pendentes ?? "-", pacotes: pacs
  };
  document.getElementById("wppModalTitle").innerText =
    "Cobranca - " + transportadora + " (" + rota + ")";
  document.getElementById("wppTextoGerado").value = montarMensagemWhatsapp(cobrancaAtualModal);
  document.getElementById("modalWhatsapp").classList.remove("hidden");
};

document.getElementById("btnCopiarWppConfirmar").addEventListener("click", async () => {
  if (!cobrancaAtualModal) return;
  const texto = document.getElementById("wppTextoGerado").value;
  await navigator.clipboard.writeText(texto);
  await supabaseClient.from("cobrancas").insert({
    transportadora: cobrancaAtualModal.transportadora, rota: cobrancaAtualModal.rota,
    pacotes_incluidos: cobrancaAtualModal.pacotes.map(p => p.id_pacote),
    conteudo_mensagem: texto, resultado_envio: "Copiado para WhatsApp",
    gerado_por: currentProfile.nome_completo
  });
  const novos = cobrancaAtualModal.pacotes.filter(p => p.situacao === "Nova falha");
  if (novos.length > 0) {
    await supabaseClient.from("pacotes")
      .update({ situacao: "Aguardando retorno", atualizado_em: new Date().toISOString() })
      .in("id_pacote", novos.map(p => p.id_pacote));
    await supabaseClient.from("historico").insert(novos.map(p => ({
      id_pacote: p.id_pacote, rota: p.rota, transportadora: p.transportadora,
      evento: "Cobranca gerada", situacao_anterior: "Nova falha",
      situacao_nova: "Aguardando retorno", funcionario_responsavel: currentProfile.nome_completo,
      observacoes: "Report copiado"
    })));
  }
  fecharModal("modalWhatsapp");
  await carregarTodosDados();
  alert("Mensagem copiada e cobranca registrada!");
});
window.abrirModalTratativa = (idPacote) => {
  const p = state.pacotes.find(item => item.id_pacote === idPacote);
  if (!p) return;
  document.getElementById("tratPacoteId").value = p.id_pacote;
  document.getElementById("tratRota").value = p.rota;
  document.getElementById("tratTransp").value = p.transportadora;
  document.getElementById("tratSituacaoAnterior").value = p.situacao;
  document.getElementById("tratPacoteResumo").innerHTML =
    "<strong>Pacote:</strong> " + p.id_pacote + " | <strong>Rota:</strong> " + p.rota +
    "<br><strong>Transportadora:</strong> " + p.transportadora +
    " | <strong>Situacao:</strong> " + p.situacao;
  document.getElementById("tratObservacoes").value = "";
  document.getElementById("tratNovaSituacao").value = "Em tratativa";
  document.getElementById("grupoJustificativaNaoRev").classList.add("hidden");
  document.getElementById("modalTratativa").classList.remove("hidden");
};

document.getElementById("tratNovaSituacao").addEventListener("change", (e) => {
  document.getElementById("grupoJustificativaNaoRev").classList
    .toggle("hidden", e.target.value !== "Não Revertido");
});
document.getElementById("formTratativa").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idPacote = document.getElementById("tratPacoteId").value;
  const rota = document.getElementById("tratRota").value;
  const transp = document.getElementById("tratTransp").value;
  const sitAnterior = document.getElementById("tratSituacaoAnterior").value;
  const sitSolicitada = document.getElementById("tratNovaSituacao").value;
  const observacoes = document.getElementById("tratObservacoes").value.trim();
  const justificativa = sitSolicitada === "Não Revertido"
    ? document.getElementById("tratJustificativa").value : null;

  if (observacoes.length < 10) { alert("Escreva pelo menos 10 caracteres."); return; }
  const isNaoRev = sitSolicitada === "Não Revertido";
  const isAdmin = currentProfile.role === "admin_srj15";

  const { error: errTrat } = await supabaseClient.from("tratativas").insert({
    id_pacote: idPacote, rota, transportadora: transp,
    situacao_solicitada: sitSolicitada, motivo_nao_reversao: justificativa,
    observacoes_detalhadas: observacoes,
    funcionario_responsavel: currentProfile.nome_completo,
    criado_por_uid: currentUser.id,
    situacao_aprovacao: isNaoRev ? (isAdmin ? "Aprovada" : "Aguardando aprovação") : "N/A",
    responsavel_decisao_gestao: (isNaoRev && isAdmin) ? currentProfile.nome_completo : null,
    data_hora_decisao: (isNaoRev && isAdmin) ? new Date().toISOString() : null
  });
  if (errTrat) { alert("Erro: " + errTrat.message); return; }

  let sitFinal = sitAnterior;
  if (!isNaoRev || isAdmin) {
    sitFinal = sitSolicitada;
    await supabaseClient.from("pacotes")
      .update({ situacao: sitFinal, atualizado_em: new Date().toISOString() })
      .eq("id_pacote", idPacote);
  }
  await supabaseClient.from("historico").insert({
    id_pacote: idPacote, rota, transportadora: transp,
    evento: isNaoRev && !isAdmin ? "Solicitacao Nao Revertido" : "Atualizacao tratativa",
    situacao_anterior: sitAnterior,
    situacao_nova: isNaoRev && !isAdmin ? sitAnterior + " (Aguardando aprovacao)" : sitFinal,
    funcionario_responsavel: currentProfile.nome_completo, justificativa, observacoes
  });
  fecharModal("modalTratativa");
  await carregarTodosDados();
  alert("Tratativa registrada!");
});
function renderizarAprovacoesPendentes() {
  const container = document.getElementById("listaAprovacoesPendentes");
  const pendentes = state.tratativas.filter(
    t => t.situacao_aprovacao === "Aguardando aprovação"
  );
  container.innerHTML = pendentes.map(t =>
    '<div class="aprov-card"><div style="flex:1;">' +
    '<div><strong>Pacote:</strong> <code>' + t.id_pacote + '</code>' +
    ' | <strong>Rota:</strong> ' + t.rota +
    ' | <strong>Transportadora:</strong> ' + t.transportadora + '</div>' +
    '<div style="margin-top:4px;"><strong>Justificativa:</strong> ' +
    '<span class="text-red">' + t.motivo_nao_reversao + '</span></div>' +
    '<div style="font-size:12px; color:#555;">Solicitado por: ' +
    t.funcionario_responsavel + '</div>' +
    '<div class="aprov-obs">"' + t.observacoes_detalhadas + '"</div></div>' +
    '<div style="display:flex; flex-direction:column; gap:8px;">' +
    '<button class="btn btn-green" onclick="decidirNaoRevertido(\'' +
    t.id + '\', \'' + t.id_pacote + '\', \'' + t.rota + '\', \'' +
    t.transportadora + '\', true)">Aprovar</button>' +
    '<button class="btn btn-red" onclick="decidirNaoRevertido(\'' +
    t.id + '\', \'' + t.id_pacote + '\', \'' + t.rota + '\', \'' +
    t.transportadora + '\', false)">Rejeitar</button></div></div>'
  ).join("") || '<p class="text-muted">Nenhuma solicitacao pendente.</p>';
}
window.decidirNaoRevertido = async (tratId, idPacote, rota, transp, aprovado) => {
  const obsGestao = prompt(
    aprovado ? "Observacao da gestao (opcional):" : "Motivo da rejeicao (obrigatorio):"
  );
  if (!aprovado && (!obsGestao || obsGestao.trim().length < 5)) {
    alert("Informe o motivo da rejeicao.");
    return;
  }
  await supabaseClient.from("tratativas").update({
    situacao_aprovacao: aprovado ? "Aprovada" : "Rejeitada",
    responsavel_decisao_gestao: currentProfile.nome_completo,
    decidido_por_uid: currentUser.id,
    data_hora_decisao: new Date().toISOString(),
    observacoes_gestao: obsGestao || ""
  }).eq("id", tratId);
  if (aprovado) {
    await supabaseClient.from("pacotes")
      .update({ situacao: "Não Revertido", atualizado_em: new Date().toISOString() })
      .eq("id_pacote", idPacote);
  }
  await supabaseClient.from("historico").insert({
    id_pacote: idPacote, rota, transportadora: transp,
    evento: aprovado ? "Nao Revertido APROVADO" : "Nao Revertido REJEITADO",
    situacao_anterior: "Aguardando aprovacao",
    situacao_nova: aprovado ? "Não Revertido" : "Mantido em tratativa",
    funcionario_responsavel: currentProfile.nome_completo,
    observacoes: obsGestao || "-"
  });
  await carregarTodosDados();
};

function renderizarHistorico() {
  const tbody = document.querySelector("#tabelaHistorico tbody");
  tbody.innerHTML = state.historico.map(h =>
    '<tr><td>' + new Date(h.data_hora).toLocaleString("pt-BR") + '</td>' +
    '<td><code>' + h.id_pacote + '</code></td><td>' + h.rota + '</td>' +
    '<td>' + h.transportadora + '</td><td><strong>' + h.evento + '</strong></td>' +
    '<td>' + (h.situacao_anterior || "-") + ' -> ' + (h.situacao_nova || "-") + '</td>' +
    '<td>' + h.funcionario_responsavel + '</td>' +
    '<td>' + (h.justificativa ? '[' + h.justificativa + '] ' : "") +
    (h.observacoes || "") + '</td></tr>'
  ).join("");
}
document.getElementById("cadRole").addEventListener("change", (e) => {
  document.getElementById("cadGrupoTransp").classList
    .toggle("hidden", e.target.value === "admin_srj15");
});

document.getElementById("formNovoUsuario").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nome = document.getElementById("cadNome").value.trim();
  const email = document.getElementById("cadEmail").value.trim();
  const password = document.getElementById("cadSenha").value;
  const role = document.getElementById("cadRole").value;
  const transp = role === "transportadora"
    ? document.getElementById("cadTransportadora").value : null;

  const tempClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data, error } = await tempClient.auth.signUp({ email, password });
  if (error || !data.user) {
    alert("Erro ao criar conta: " + (error?.message || "Verifique o e-mail."));
    return;
  }
  const { error: errPerfil } = await supabaseClient.from("perfis_usuarios").insert({
    id: data.user.id, nome_completo: nome, email, role, transportadora_nome: transp
  });
  if (errPerfil) { alert("Erro ao vincular perfil: " + errPerfil.message); return; }

  const fb = document.getElementById("cadFeedback");
  fb.innerText = "Usuario " + nome + " criado com sucesso!";
  fb.classList.remove("hidden");
  document.getElementById("formNovoUsuario").reset();
});
document.getElementById("btnExportarExcel").addEventListener("click", () => {
  const wb = XLSX.utils.book_new();
  const abaPac = state.pacotes.map(p => ({
    Data: p.data_ocorrencia, Rota: p.rota, ID_Pacote: p.id_pacote,
    Motivo: p.motivo, Motorista: p.motorista, Placa: p.placa,
    Transportadora: p.transportadora, Situacao: p.situacao
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaPac), "PACOTES");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.rotas), "ROTAS");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.historico), "HISTORICO");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.tratativas), "TRATATIVAS");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.cobrancas), "COBRANCAS");
  XLSX.writeFile(wb, "Monitoramento_SRJ15_" + obterDataHojeISO() + ".xlsx");
});

function configurarEventosUI() {
  document.querySelectorAll(".nav-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".nav-tab").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.tab).classList.add("active");
    });
  });
  ["filtroData", "filtroCiclo", "filtroTransportadora", "filtroSituacao", "filtroBusca"]
    .forEach(id => document.getElementById(id).addEventListener("input", renderizarTudo));
  document.getElementById("btnLimparFiltros").addEventListener("click", () => {
    document.getElementById("filtroCiclo").value = "";
    document.getElementById("filtroTransportadora").value = "";
    document.getElementById("filtroSituacao").value = "";
    document.getElementById("filtroBusca").value = "";
    renderizarTudo();
  });
  document.getElementById("btnColarRotas").addEventListener("click", () => {
    document.getElementById("modalColarRotas").classList.remove("hidden");
  });
  document.getElementById("btnSyncAgora").addEventListener("click", sincronizarBaseTesteCSV);
}
window.toggleDetalhesRota = (id) => document.getElementById(id)?.classList.toggle("hidden");
window.fecharModal = (id) => document.getElementById(id)?.classList.add("hidden");
window.focarTransportadora = (nome) => {
  document.getElementById("filtroTransportadora").value = nome;
  renderizarTudo();
};

function renderBadgeSituacao(sit) {
  const m = {
    "Nova falha": "st-nova", "Aguardando retorno": "st-aguardando",
    "Em tratativa": "st-tratativa", "Reversão alinhada": "st-alinhada",
    "Revertido": "st-revertido", "Não Revertido": "st-naorevertido"
  };
  return '<span class="status-pill ' + (m[sit] || 'st-nova') + '">' + sit + '</span>';
}

function formatarMinutosHHMM(t) {
  if (!t || t <= 0) return "00:00 h";
  return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0") + " h";
}

function obterDataHojeISO() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function normalizarTransportadora(n) {
  if (!n) return "Nao identificada";
  const k = n.trim().toLowerCase();
  if (k.includes("deluna")) return "Deluna";
  if (k.includes("decargo")) return "Decargo";
  if (k.includes("eco express")) return "Eco Express";
  if (k.includes("on time")) return "On Time Serviços";
  if (k.includes("hawk")) return "Hawk Transportes";
  if (k.includes("parceiro spot")) return "Parceiro Spot Solucoes";
  if (k.includes("a l c") || k.includes("alc ")) return "A L C Transportes";
  if (k.includes("m. j.") || k.includes("mj ")) return "M. J. Transportes";
  if (k.includes("coopmetro")) return "Coopmetro";
  return n.trim();
}
function renderizarTabelaTransportadoras(rotas, pacotes) {
  garantirControleOrdenacaoTransp();
  const tabela = document.getElementById("tabelaTransportadoras");
  const ths = tabela.querySelectorAll("thead th");
  const cols = [
    ["TRANSPORTADORA", "nome"], ["ROTAS", "qtdRotas"], ["PACOTES", "totalPac"],
    ["ENTREGUES", "ent"], ["PENDENTES", "pend"], ["FALHAS", "fal"],
    ["% FALHA", "percFalha"], ["REVERTIDOS", "rev"], ["NAO REV.", "naoRev"],
    ["% REVERSAO", "percRev"], ["DS REAL", "ds"]
  ];
  cols.forEach(([label, campo], i) => {
    if (!ths[i]) return;
    const seta = sortTransp.campo === campo
      ? (sortTransp.direcao === "asc" ? " ▲" : " ▼") : "";
    ths[i].style.cursor = "pointer";
    ths[i].onclick = () => ordenarTranspPor(campo);
    ths[i].innerText = label + seta;
  });

  const nomes = new Set([
    ...rotas.map(r => r.transportadora), ...pacotes.map(p => p.transportadora)
  ]);
  const linhas = Array.from(nomes).map(nome => {
    const rT = rotas.filter(r => r.transportadora === nome);
    const pT = pacotes.filter(p => p.transportadora === nome);
    const totalPac = rT.reduce((s, r) => s + (r.total_pacotes || 0), 0);
    const ent = rT.reduce((s, r) => s + (r.entregues || 0), 0);
    const pend = rT.reduce((s, r) => s + (r.pendentes || 0), 0);
    const fal = Math.max(rT.reduce((s, r) => s + (r.falhas || 0), 0), pT.length);
    const rev = pT.filter(p => p.situacao === "Revertido").length;
    const naoRev = pT.filter(p => p.situacao === "Não Revertido").length;
    const percFalha = totalPac > 0 ? Number(((fal / totalPac) * 100).toFixed(1)) : 0;
    const percRev = pT.length > 0 ? Number(((rev / pT.length) * 100).toFixed(1)) : 0;
    const ds = totalPac > 0 ? Number((((ent + rev) / totalPac) * 100).toFixed(1)) : -1;
    return { nome, qtdRotas: rT.length, totalPac, ent, pend, fal, percFalha, rev, naoRev, percRev, ds };
  });

  const mult = sortTransp.direcao === "asc" ? 1 : -1;
  linhas.sort((a, b) => {
    if (sortTransp.campo === "nome") return a.nome.localeCompare(b.nome) * mult;
    return ((a[sortTransp.campo] ?? 0) - (b[sortTransp.campo] ?? 0)) * mult;
  });

  tabela.querySelector("tbody").innerHTML = linhas.map(l => {
    const corDs = l.ds >= 98 ? "#16a34a" : (l.ds >= 95 ? "#d97706" : "#dc2626");
    const badgePend = l.pend > 0
      ? '<span class="pill-num pill-warn">' + l.pend + '</span>'
      : '<span class="pill-num pill-neutral">0</span>';
    const badgeFal = l.fal > 0
      ? '<span class="pill-num pill-bad">' + l.fal + '</span>'
      : '<span class="pill-num pill-ok">0</span>';
    const badgeRev = l.rev > 0
      ? '<span class="pill-num pill-ok">' + l.rev + '</span>'
      : '<span class="pill-num pill-neutral">0</span>';
    const badgeNaoRev = l.naoRev > 0
      ? '<span class="pill-num pill-bad">' + l.naoRev + '</span>'
      : '<span class="pill-num pill-neutral">0</span>';
    const celDs = l.ds >= 0
      ? '<strong style="color:' + corDs + ';font-size:14px;">' + l.ds.toFixed(1) + '%</strong>' +
        '<div class="ds-bar-wrap"><div class="ds-bar-fill" style="width:' +
        Math.min(100, l.ds) + '%;background:' + corDs + ';"></div></div>'
      : '-';
    return '<tr><td><strong>' + l.nome + '</strong></td>' +
      '<td>' + l.qtdRotas + '</td><td><strong>' + l.totalPac + '</strong></td>' +
      '<td class="text-green"><strong>' + l.ent + '</strong></td><td>' + badgePend + '</td>' +
      '<td>' + badgeFal + '</td><td>' + l.percFalha.toFixed(1) + '%</td>' +
      '<td>' + badgeRev + '</td><td>' + badgeNaoRev + '</td>' +
      '<td>' + l.percRev.toFixed(1) + '%</td><td>' + celDs + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="focarTransportadora(\'' +
      l.nome + '\')">Focar</button></td></tr>';
  }).join("") || '<tr><td colspan="12" class="text-muted">Nenhum dado.</td></tr>';
}
function gerarTextoReportHoraHora() {
  const { rotasFiltradas: rotas, pacotesFiltrados: pacs } = obterDadosFiltrados();
  const transp = document.getElementById("filtroTransportadora").value;
  const ciclo = document.getElementById("filtroCiclo").value;
  const escopo = [transp || "GERAL (todas)", ciclo].filter(Boolean).join(" - ");
  const agora = new Date().toLocaleString("pt-BR");
  const nl = String.fromCharCode(10);

  const totalPac = rotas.reduce((s, r) => s + (r.total_pacotes || 0), 0) || pacs.length;
  const entBase = rotas.reduce((s, r) => s + (r.entregues || 0), 0);
  const pend = rotas.reduce((s, r) => s + (r.pendentes || 0), 0);
  const fal = Math.max(rotas.reduce((s, r) => s + (r.falhas || 0), 0), pacs.length);
  const amb = rotas.filter(r => r.is_ambulancia).length;

  const novas = pacs.filter(x => x.situacao === "Nova falha").length;
  const aguard = pacs.filter(x => x.situacao === "Aguardando retorno").length;
  const trat = pacs.filter(x => x.situacao === "Em tratativa").length;
  const alinh = pacs.filter(x => x.situacao === "Reversão alinhada").length;
  const rev = pacs.filter(x => x.situacao === "Revertido").length;
  const naoRev = pacs.filter(x => x.situacao === "Não Revertido").length;

  const entEfet = entBase + rev;
  const dsReal = totalPac > 0 ? ((entEfet / totalPac) * 100).toFixed(1).replace(".", ",") : "0,0";
  const dsPoss = totalPac > 0 ? (((entEfet + pend) / totalPac) * 100).toFixed(1).replace(".", ",") : "0,0";
  const meta = (state.parametros.META_DS || "98,0").toString().replace(".", ",");
  const rStem = rotas.filter(r => (r.stem_out_min || 0) > 0);
  const medStem = rStem.length ? Math.round(rStem.reduce((s, r) => s + r.stem_out_min, 0) / rStem.length) : 0;
  const fin = rotas.filter(r => r.situacao_operacional === "Finalizada");
  const finOk = fin.filter(r => (r.orh_min || 0) > 0 && r.orh_min < 520).length;

  const topFalhas = [...rotas].filter(r => (r.falhas || 0) > 0)
    .sort((a, b) => (b.falhas - a.falhas) || (b.pendentes - a.pendentes)).slice(0, 5)
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | Falhas: " + r.falhas + " | Pend: " + r.pendentes);

  const emRua = rotas.filter(r => r.situacao_operacional !== "Finalizada")
    .sort((a, b) => (b.orh_min || 0) - (a.orh_min || 0))
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | ORH: " + formatarMinutosHHMM(r.orh_min) + " | Pend: " + r.pendentes + " | Falhas: " + r.falhas);

  const e = (cp) => String.fromCodePoint(cp);
  return [
    e(0x1F69A) + " *MONITORAMENTO SRJ15 - " + escopo.toUpperCase() + "*",
    e(0x23F0) + " " + agora, "",
    e(0x1F4CA) + " *Resumo Operacional*",
    "- Rotas: " + rotas.length + " (Ambulancias: " + amb + ")",
    "- DS Real: *" + dsReal + "%* (Meta " + meta + "%)",
    "- DS Possivel: *" + dsPoss + "%* (se entregar " + pend + " pendentes)",
    "- Entregues: " + entEfet + " / " + totalPac + " pacotes",
    "- Falhas: " + fal + " | Pendentes: " + pend,
    "- Stem Out Medio: " + formatarMinutosHHMM(medStem) + " | ORH < 08:40h: " + finOk + "/" + fin.length, "",
    e(0x1F6E0) + " *Status das Tratativas (Insucessos)*",
    "- Nova falha: " + novas + " | Aguardando retorno: " + aguard,
    "- Em tratativa: " + trat + " | Reversao alinhada: " + alinh,
    "- Revertidos: *" + rev + "* | Nao Revertidos (sem reversao): *" + naoRev + "*", "",
    e(0x26A0) + " *Rotas para Atencao (Maior Falha de Entrega)*",
    topFalhas.length ? topFalhas.join(nl) : "Nenhuma rota com falha registrada.", "",
    e(0x1F6A8) + " *Rotas em Andamento na Rua (" + emRua.length + ")*",
    emRua.length ? emRua.join(nl) : "Todas as rotas finalizadas.", "",
    "_Relatorio gerado automaticamente pelo Painel SRJ15._"
  ].join(nl);
}
function ativarBotaoReportHoraHora() {
  const ref = document.getElementById("btnExportarExcel") || document.getElementById("btnSyncAgora");
  if (!ref || document.getElementById("btnReportHoraHora")) return;
  const btn = document.createElement("button");
  btn.id = "btnReportHoraHora";
  btn.type = "button";
  btn.className = "btn btn-zap-geral";
  btn.innerText = String.fromCodePoint(0x1F4F2) + " Report Hora x Hora";
  btn.onclick = async () => {
    const txt = gerarTextoReportHoraHora();
    cobrancaAtualModal = null;
    if (navigator.clipboard) await navigator.clipboard.writeText(txt).catch(() => {});
    document.getElementById("wppModalTitle").innerText = "Report Hora x Hora (Copiado!)";
    document.getElementById("wppTextoGerado").value = txt;
    document.getElementById("modalWhatsapp").classList.remove("hidden");
  };
  ref.parentNode.insertBefore(btn, ref);
  document.getElementById("btnCopiarWppConfirmar")?.addEventListener("click", async () => {
    if (cobrancaAtualModal) return;
    const t = document.getElementById("wppTextoGerado").value;
    if (navigator.clipboard) await navigator.clipboard.writeText(t).catch(() => {});
    fecharModal("modalWhatsapp");
    alert("Report Hora x Hora copiado!");
  });
}
ativarBotaoReportHoraHora();
function isMotivoTransferido(raw) {
  const k = (raw || "").toString().trim().toLowerCase();
  return k === "transferred" || k === "transferido" || k.includes("transferred");
}

function normalizarMotivo(raw) {
  const k = (raw || "").toString().trim().toLowerCase();
  if (!k || k === "motivo não informado" || k === "motivo nao informado" || k === "null" || k === "-") return "Motivo não informado";
  if (k.includes("estabelecimento fechado") || k.includes("comércio fechado") || k.includes("comercio fechado")) return "Comércio fechado";
  if (k.includes("ninguém no endereço") || k.includes("ninguem no endereco") || k.includes("comprador ausente")) return "Comprador ausente";
  if (k.includes("área inacessível") || k.includes("area inacessivel")) return "Área inacessível";
  if (k.includes("buyer_moved") || k.includes("mudou")) return "Comprador mudou-se";
  if (k.includes("recusado")) return "Recusado pelo comprador";
  if (k.includes("outra área") || k.includes("outra area")) return "Pacote de outra área";
  if (k.includes("não visitado") || k.includes("nao visitado")) return "Não visitado";
  if (k.includes("palavra-chave") || k.includes("palavra chave")) return "Palavra-chave incorreta";
  if (k.includes("faltam dados") || k.includes("endereço incorreto") || k.includes("endereco incorreto")) return "Endereço incorreto";
  if (k.includes("perdido") || k === "faltante") return "Faltante";
  if (k.includes("damaged") || k.includes("avariado")) return "Pacote avariado";
  if (k.includes("blocked") || k.includes("fraude")) return "Fraude";
  return raw.toString().trim();
}
const _origObterDadosFiltrados = obterDadosFiltrados;
obterDadosFiltrados = function() {
  state.pacotes.forEach(p => {
    if (!isMotivoTransferido(p.motivo)) p.motivo = normalizarMotivo(p.motivo);
  });
  const res = _origObterDadosFiltrados();
  res.pacotesFiltrados = res.pacotesFiltrados.filter(p => !isMotivoTransferido(p.motivo));
  return res;
};

const _origRenderizarKPIs = renderizarKPIs;
renderizarKPIs = function(rotas, pacotes) {
  state.parametros.META_DS = "98.60";
  _origRenderizarKPIs(rotas, pacotes);
  const elMeta = document.getElementById("kpiDsMeta");
  if (elMeta) elMeta.innerText = "Meta: 98,60%";
  const elDs = document.getElementById("kpiDsReal");
  if (elDs) {
    const val = parseFloat(elDs.innerText.replace("%", "").replace(",", ".")) || 0;
    const atingiu = val >= 98.6;
    elDs.style.color = atingiu ? "#16a34a" : (val >= 97.0 ? "#d97706" : "#dc2626");
    const card = elDs.closest(".kpi-card");
    if (card) {
      card.style.borderLeftColor = atingiu ? "#16a34a" : "#dc2626";
      card.style.background = atingiu
        ? "linear-gradient(135deg, #dcfce7 0%, #f0fdf4 100%)"
        : "linear-gradient(135deg, #ffffff 75%, #fef2f2 100%)";
    }
  }
};
const _origRenderizarTudo = renderizarTudo;
renderizarTudo = function() {
  _origRenderizarTudo();
  document.querySelectorAll("td").forEach(td => {
    if (td.textContent.trim() === "Motivo não informado") {
      td.innerHTML = '<span class="pill-num pill-warn">Motivo não informado (Verificar)</span>';
    }
  });
};

const _origAbrirModalTratativa = window.abrirModalTratativa;
window.abrirModalTratativa = (idPacote) => {
  _origAbrirModalTratativa(idPacote);
  const p = state.pacotes.find(item => item.id_pacote === idPacote);
  if (!p) return;
  let grp = document.getElementById("grupoMotivoReal");
  if (!grp) {
    grp = document.createElement("div");
    grp.id = "grupoMotivoReal";
    grp.className = "form-group";
    grp.style.cssText = "background:#fef3c7;border:1px solid #f59e0b;padding:10px;border-radius:8px;margin-bottom:10px;";
    const opts = ["Comércio fechado","Comprador ausente","Área inacessível","Comprador mudou-se","Recusado pelo comprador","Pacote de outra área","Não visitado","Palavra-chave incorreta","Endereço incorreto","Faltante","Pacote avariado","Fraude"]
      .map(m => '<option value="' + m + '">' + m + '</option>').join("");
    grp.innerHTML = '<label style="color:#92400e;font-weight:700;">Motivo Real (Obrigatório para Motivo não informado)</label>' +
      '<select id="tratMotivoReal" class="form-control"><option value="">-- Selecione o motivo real --</option>' + opts + '</select>';
    const form = document.getElementById("formTratativa");
    form.insertBefore(grp, form.querySelector(".form-group"));
  }
  grp.classList.toggle("hidden", normalizarMotivo(p.motivo) !== "Motivo não informado");
  document.getElementById("tratMotivoReal").value = "";
};

document.getElementById("formTratativa").addEventListener("submit", async (e) => {
  const grp = document.getElementById("grupoMotivoReal");
  if (grp && !grp.classList.contains("hidden")) {
    const novoMot = document.getElementById("tratMotivoReal").value;
    if (!novoMot) {
      e.preventDefault(); e.stopImmediatePropagation();
      alert("Selecione o Motivo Real do insucesso antes de salvar!");
      return;
    }
    await supabaseClient.from("pacotes").update({ motivo: novoMot }).eq("id_pacote", document.getElementById("tratPacoteId").value);
  }
}, true);
function montarSecaoMotivosReport(pacs) {
  const nl = String.fromCharCode(10);
  const criticos = [
    "\u00c1rea inacess\u00edvel",
    "Pacote de outra \u00e1rea",
    "N\u00e3o visitado",
    "Faltante"
  ];
  const mapa = {};
  pacs.forEach(p => {
    const m = normalizarMotivo(p.motivo);
    if (!mapa[m]) mapa[m] = { total: 0, naoRev: 0, listaNaoRev: [] };
    mapa[m].total++;
    if (p.situacao === "Não Revertido" || p.situacao === "N\u00e3o Revertido") {
      mapa[m].naoRev++;
      mapa[m].listaNaoRev.push(p);
    }
  });

  const linhasResumo = Object.entries(mapa)
    .sort((a, b) => b[1].total - a[1].total)
    .map(([mot, d]) => {
      const emTrat = d.total - d.naoRev;
      return "- " + mot + ": " + d.total + " (" + d.naoRev + " Nao Rev. | " + emTrat + " em tratativa)";
    });

  const blocosJust = [];
  criticos.forEach(motCrit => {
    const grupo = mapa[motCrit];
    if (!grupo || !grupo.listaNaoRev.length) return;
    blocosJust.push("*" + motCrit + " (" + grupo.listaNaoRev.length + " Nao Rev.):*");
    grupo.listaNaoRev.forEach(p => {
      const tr = state.tratativas.find(t => t.id_pacote === p.id_pacote && t.observacoes_detalhadas);
      const obs = tr ? tr.observacoes_detalhadas.trim() : "Sem observacao registrada";
      blocosJust.push("  - " + p.rota + " | " + p.id_pacote + " (" + p.transportadora + "): " + obs);
    });
  });

  return { linhasResumo, blocosJust, nl };
}
function montarCorpoReportHoraHora(d) {
  const nl = String.fromCharCode(10);
  const e = (cp) => String.fromCodePoint(cp);
  const out = [
    e(0x1F69A) + " *MONITORAMENTO SRJ15 - " + d.escopo.toUpperCase() + "*",
    e(0x23F0) + " " + new Date().toLocaleString("pt-BR"), "",
    e(0x1F4CA) + " *Resumo Operacional*",
    "- Rotas: " + d.rotasLen + " (Ambul\u00e2ncias: " + d.amb + ")",
    "- DS Real: *" + d.dsReal + "%* (Meta 98,60%)",
    "- DS Poss\u00edvel: *" + d.dsPoss + "%* (entregando os " + d.pend + " pendentes)",
    "- Entregues: " + d.entEfet + " / " + d.totalPac + " pacotes",
    "- Falhas: " + d.fal + " | Pendentes: " + d.pend,
    "- Stem Out M\u00e9dio: " + formatarMinutosHHMM(d.medStem) + " | ORH < 08:40h: " + d.finOk + "/" + d.finLen, "",
    e(0x1F6E0) + " *Status das Tratativas (Insucessos)*",
    "- Nova falha: " + d.novas + " | Aguardando retorno: " + d.aguard,
    "- Em tratativa: " + d.trat + " | Revers\u00e3o alinhada: " + d.alinh,
    "- Revertidos: *" + d.rev + "* | N\u00e3o Revertidos: *" + d.naoRev + "*", "",
    e(0x1F4CB) + " *Motivos de Insucesso (Total vs. N\u00e3o Revertidos)*",
    d.linhasResumo.length ? d.linhasResumo.join(nl) : "Nenhum insucesso registrado."
  ];
  if (d.blocosJust.length) {
    out.push("", e(0x1F50E) + " *Justificativas - N\u00e3o Revertidos Cr\u00edticos*", d.blocosJust.join(nl));
  }
  out.push(
    "", e(0x26A0) + " *Rotas para Aten\u00e7\u00e3o (Maior Falha de Entrega)*",
    d.topFalhas.length ? d.topFalhas.join(nl) : "Nenhuma rota com falha registrada.",
    "", e(0x1F6A8) + " *Rotas em Andamento na Rua (" + d.emRua.length + ")*",
    d.emRua.length ? d.emRua.join(nl) : "Todas as rotas finalizadas.",
    "", "_Relat\u00f3rio gerado automaticamente pelo Painel SRJ15._"
  );
  return out.join(nl);
}
gerarTextoReportHoraHora = function() {
  const { rotasFiltradas: rotas, pacotesFiltrados: pacs } = obterDadosFiltrados();
  const transp = document.getElementById("filtroTransportadora").value;
  const ciclo = document.getElementById("filtroCiclo").value;
  const escopo = [transp || "GERAL (todas)", ciclo].filter(Boolean).join(" - ");
  const totalPac = rotas.reduce((s, r) => s + (r.total_pacotes || 0), 0) || pacs.length;
  const entBase = rotas.reduce((s, r) => s + (r.entregues || 0), 0);
  const pend = rotas.reduce((s, r) => s + (r.pendentes || 0), 0);
  const fal = Math.max(rotas.reduce((s, r) => s + (r.falhas || 0), 0), pacs.length);
  const amb = rotas.filter(r => r.is_ambulancia).length;
  const novas = pacs.filter(x => x.situacao === "Nova falha").length;
  const aguard = pacs.filter(x => x.situacao === "Aguardando retorno").length;
  const trat = pacs.filter(x => x.situacao === "Em tratativa").length;
  const alinh = pacs.filter(x => x.situacao === "Revers\u00e3o alinhada").length;
  const rev = pacs.filter(x => x.situacao === "Revertido").length;
  const naoRev = pacs.filter(x => x.situacao === "N\u00e3o Revertido").length;
  const entEfet = entBase + rev;
  const dsReal = totalPac > 0 ? ((entEfet / totalPac) * 100).toFixed(2).replace(".", ",") : "0,00";
  const dsPoss = totalPac > 0 ? (((entEfet + pend) / totalPac) * 100).toFixed(2).replace(".", ",") : "0,00";
  const rStem = rotas.filter(r => (r.stem_out_min || 0) > 0);
  const medStem = rStem.length ? Math.round(rStem.reduce((s, r) => s + r.stem_out_min, 0) / rStem.length) : 0;
  const fin = rotas.filter(r => r.situacao_operacional === "Finalizada");
  const finOk = fin.filter(r => (r.orh_min || 0) > 0 && r.orh_min < 520).length;
  const { linhasResumo, blocosJust } = montarSecaoMotivosReport(pacs);
  const topFalhas = [...rotas].filter(r => (r.falhas || 0) > 0)
    .sort((a, b) => (b.falhas - a.falhas) || (b.pendentes - a.pendentes)).slice(0, 5)
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | Falhas: " + r.falhas + " | Pend: " + r.pendentes);
  const emRua = rotas.filter(r => r.situacao_operacional !== "Finalizada")
    .sort((a, b) => (b.orh_min || 0) - (a.orh_min || 0))
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | ORH: " + formatarMinutosHHMM(r.orh_min) + " | Pend: " + r.pendentes + " | Falhas: " + r.falhas);
  return montarCorpoReportHoraHora({
    escopo, rotasLen: rotas.length, amb, dsReal, dsPoss, pend, entEfet, totalPac, fal,
    medStem, finOk, finLen: fin.length, novas, aguard, trat, alinh, rev, naoRev,
    linhasResumo, blocosJust, topFalhas, emRua
  });
};
const _prevRenderTransp = renderizarTabelaTransportadoras;
renderizarTabelaTransportadoras = function(rotas, pacotes) {
  _prevRenderTransp(rotas, pacotes);
  const tbody = document.querySelector("#tabelaTransportadoras tbody");
  if (!tbody) return;
  tbody.querySelectorAll("tr").forEach(tr => {
    const tds = tr.querySelectorAll("td");
    if (tds.length < 11) return;
    const tot = parseFloat(tds[2].textContent) || 0;
    const ent = parseFloat(tds[3].textContent) || 0;
    const rev = parseFloat(tds[7].textContent) || 0;
    const dsExato = tot > 0 ? ((ent + rev) / tot) * 100 : -1;
    if (dsExato < 0) return;
    const cor = dsExato >= 98.6 ? "#16a34a" : (dsExato >= 95.0 ? "#d97706" : "#dc2626");
    const st = tds[10].querySelector("strong");
    const bar = tds[10].querySelector(".ds-bar-fill");
    if (st) st.style.color = cor;
    if (bar) bar.style.background = cor;
  });
};

// === ETAPA 1: BOTAO LIMPAR DIA + TRAVA DE COLAGEM ===
(function() {
  const btnLimpar = document.getElementById("btnLimparFiltros");
  if (btnLimpar && !document.getElementById("btnLimparDia")) {
    const btnDia = document.createElement("button");
    btnDia.id = "btnLimparDia";
    btnDia.type = "button";
    btnDia.className = "btn btn-dark admin-only";
    btnDia.style.cssText = "background:#dc2626;color:#fff;margin-left:6px;";
    btnDia.textContent = "Limpar Dia";
    btnLimpar.insertAdjacentElement("afterend", btnDia);

    btnDia.addEventListener("click", async () => {
      if (currentProfile?.role !== "admin_srj15") return;
      const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
      const partes = dataAlvo.split("-");
      const dataBR = partes.length === 3 ? `${partes[2]}/${partes[1]}/${partes[0]}` : dataAlvo;
      if (!confirm(`Apagar TODAS as rotas e pacotes do dia ${dataBR} no painel?`)) return;

      const { error: errRotas } = await supabaseClient.from("rotas").delete().eq("data_leitura", dataAlvo).eq("base", "SRJ15");
      const { error: errPacs } = await supabaseClient.from("pacotes").delete().eq("data_ocorrencia", dataAlvo);
      if (errRotas || errPacs) {
        alert("Erro ao limpar: " + (errRotas?.message || errPacs?.message));
        return;
      }
      await carregarTodosDados();
      alert(`Dados do dia ${dataBR} removidos com sucesso!`);
    });
  }

  const btnColar = document.getElementById("btnProcessarColagem");
  if (btnColar) {
    btnColar.addEventListener("click", (e) => {
      const txt = document.getElementById("textoColadoLogistics")?.value || "";
      if (/\d{2}\/\d{2}\/\d{4}\t/.test(txt) && !txt.includes("bem-sucedido")) {
        e.stopImmediatePropagation();
        alert("Voce colou linhas de planilha! Este botao e apenas para a tela geral do Logistics (Ctrl+A na aba Todas as rotas).");
      }
    }, true);
  }
})();

// === ETAPA 2A: RECEPCAO AUTOMATICA DO ROBO LOGISTICS ===
window.name = "SRJ15_PAINEL";

async function aplicarPacoteSyncLogistics(payload) {
  if (currentProfile?.role !== "admin_srj15") return { ok: false, erro: "Apenas gestao" };
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  let qtdRotas = 0;
  let qtdNovos = 0;

  if (payload.textoRotas && payload.textoRotas.trim()) {
    const linhas = quebrarLinhasTexto(payload.textoRotas).map(l => l.trim()).filter(Boolean);
    const indicesRotas = [];
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i].toLowerCase();
      if (linhas[i].includes("· #") || l === "rota não planejada" || l === "rota nao planejada") indicesRotas.push(i);
    }
    const mapaRotas = new Map();
    let contAmb = 0;
    for (let k = 0; k < indicesRotas.length; k++) {
      const inicio = indicesRotas[k];
      const fim = k + 1 < indicesRotas.length ? indicesRotas[k + 1] : linhas.length;
      const blocoLinhas = linhas.slice(inicio, fim);
      const blocoTexto = blocoLinhas.join(" | ");
      const linhaTitulo = blocoLinhas[0];
      const isAmb = linhaTitulo.toLowerCase().includes("planejada") || !linhaTitulo.includes("· #");

      let transpBruta = ""; let placa = "";
      const idxPonto = blocoLinhas.findIndex((l, idx) => idx > 0 && idx < 6 && l === "·");
      if (idxPonto > 0) { transpBruta = blocoLinhas[idxPonto - 1] || ""; placa = blocoLinhas[idxPonto + 1] || ""; }
      else if (blocoLinhas[1] && blocoLinhas[1].includes("·")) { const pT = blocoLinhas[1].split("·").map(s => s.trim()); transpBruta = pT[0] || ""; placa = pT[1] || ""; }
      const transportadora = normalizarTransportadora(transpBruta);

      let rotaCodigo = ""; let ciclo = "";
      if (isAmb) { contAmb++; rotaCodigo = "AMB_" + (placa || contAmb); ciclo = "AMBULANCIA"; }
      else { rotaCodigo = linhaTitulo.split("· #")[0].trim().toUpperCase(); ciclo = rotaCodigo.includes("_") ? rotaCodigo.split("_")[1] : ""; }

      let motorista = "";
      const idxSrj = blocoLinhas.findIndex(l => l.startsWith("SRJ15"));
      if (idxSrj !== -1) {
        for (let j = idxSrj + 1; j < Math.min(blocoLinhas.length, idxSrj + 5); j++) {
          const cand = blocoLinhas[j];
          if (cand !== "·" && cand !== "AM1" && cand !== "PM1" && cand !== "MLP") { motorista = cand; break; }
        }
      }

      const linhaResumo = blocoLinhas.find(l => l.includes("pendente") && l.includes("bem-sucedido")) || blocoTexto;
      const pend = extrairNumeroAntesDe(linhaResumo, "pendente");
      const fal = extrairNumeroAntesDe(linhaResumo, "com falha");
      const ent = extrairNumeroAntesDe(linhaResumo, "bem-sucedido");
      const total = pend + fal + ent;
      const ds = total > 0 ? Number(((ent / total) * 100).toFixed(2)) : 0;

      const ozhMin = extrairHorarioBloco(blocoLinhas, "OZH");
      const orhMin = extrairHorarioBloco(blocoLinhas, "ORH");
      const stemOutMin = (orhMin > 0 && ozhMin > 0 && orhMin >= ozhMin) ? (orhMin - ozhMin) : 0;
      const situacaoOp = (blocoTexto.toLowerCase().includes("finalizada") || blocoTexto.toLowerCase().includes("conclu")) ? "Finalizada" : "Em andamento";

      mapaRotas.set(rotaCodigo, {
        data_leitura: dataAlvo, base: "SRJ15", rota: rotaCodigo, ciclo, transportadora, motorista, placa,
        total_pacotes: total, entregues: ent, pendentes: pend, falhas: fal, ds_rota: ds,
        situacao_operacional: situacaoOp, ozh_min: ozhMin, orh_min: orhMin, stem_out_min: stemOutMin,
        is_ambulancia: isAmb, ultima_atualizacao: new Date().toISOString()
      });
    }
    const rotasExtraidas = Array.from(mapaRotas.values());
    if (rotasExtraidas.length > 0) {
      const { error } = await supabaseClient.from("rotas").upsert(rotasExtraidas, { onConflict: "data_leitura,base,rota" });
      if (error) return { ok: false, erro: error.message };
      qtdRotas = rotasExtraidas.length;
    }
  }

  if (Array.isArray(payload.pacotesFalha) && payload.pacotesFalha.length > 0) {
    const mapEx = {};
    state.pacotes.forEach(p => { mapEx[p.id_pacote] = p; });
    const novos = [];
    const hist = [];

    for (const item of payload.pacotesFalha) {
      const idPac = String(item.id_pacote || "").trim();
      if (!idPac) continue;
      const transpNorm = normalizarTransportadora(item.transportadora || "");
      const motivoLimpo = item.motivo || "Motivo não informado";

      if (!mapEx[idPac]) {
        novos.push({
          id_pacote: idPac, data_ocorrencia: dataAlvo, rota: item.rota || "",
          ordem: "-", motivo: motivoLimpo, motorista: item.motorista || "",
          placa: item.placa || "", transportadora: transpNorm, situacao: "Nova falha"
        });
        hist.push({
          id_pacote: idPac, rota: item.rota || "", transportadora: transpNorm,
          evento: "Nova falha identificada", situacao_anterior: "-", situacao_nova: "Nova falha",
          funcionario_responsavel: "Robo Logistics", observacoes: "Motivo: " + motivoLimpo
        });
      } else if (mapEx[idPac].motivo === "Motivo não informado" && motivoLimpo !== "Motivo não informado") {
        await supabaseClient.from("pacotes").update({ motivo: motivoLimpo }).eq("id_pacote", idPac);
      }
    }

    if (novos.length > 0) {
      const { error: errP } = await supabaseClient.from("pacotes").upsert(novos, { onConflict: "id_pacote" });
      if (errP) return { ok: false, erro: errP.message };
      await supabaseClient.from("historico").insert(hist);
      qtdNovos = novos.length;
    }
  }

  await carregarTodosDados();

  let badge = document.getElementById("badgeRoboSync");
  if (!badge) {
    const titleEl = document.querySelector(".topbar-title");
    if (titleEl) {
      badge = document.createElement("span");
      badge.id = "badgeRoboSync";
      badge.style.cssText = "background:#16a34a;color:#fff;font-size:11px;padding:3px 8px;border-radius:6px;margin-left:8px;font-weight:600;";
      titleEl.appendChild(badge);
    }
  }
  if (badge) {
    badge.textContent = "Robo Sync: " + new Date().toLocaleTimeString("pt-BR") + " (" + qtdRotas + " rotas | +" + qtdNovos + " falhas)";
  }

  return { ok: true, rotas: qtdRotas, novosPacotes: qtdNovos };
}

window.addEventListener("message", async (event) => {
  if (event.origin !== "https://envios.adminml.com") return;
  if (!event.data || event.data.type !== "SRJ15_SYNC_PAYLOAD") return;
  const res = await aplicarPacoteSyncLogistics(event.data);
  if (event.source) {
    event.source.postMessage({ type: "SRJ15_SYNC_ACK", ...res }, event.origin);
  }
});

(function() {
  const btnColar = document.getElementById("btnProcessarColagem");
  if (btnColar) {
    btnColar.addEventListener("click", async (e) => {
      const txt = (document.getElementById("textoColadoLogistics")?.value || "").trim();
      if (txt.startsWith("{") && txt.includes('"SRJ15_SYNC_PAYLOAD"')) {
        e.stopImmediatePropagation();
        try {
          const obj = JSON.parse(txt);
          const res = await aplicarPacoteSyncLogistics(obj);
          if (!res.ok) { alert("Erro: " + res.erro); return; }
          fecharModal("modalColarRotas");
          document.getElementById("textoColadoLogistics").value = "";
          alert("Sincronizado! " + res.rotas + " rotas e +" + res.novosPacotes + " novos insucessos.");
        } catch (err) {
          alert("JSON invalido: " + err.message);
        }
      }
    }, true);
  }
})();
// === ETAPA 3: ALERTA DE DIVERGENCIA, INCLUSAO MANUAL E COBRANCAS SEPARADAS ===
function obterDivergenciasRotas(rotas) {
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dataAlvo);
  const divergencias = [];

  (rotas || []).forEach(r => {
    const pacsRota = pacsDia.filter(p => p.rota === r.rota);
    const faltantes = (Number(r.falhas) || 0) - pacsRota.length;
    if (faltantes > 0) {
      divergencias.push({
        rota: r.rota,
        transportadora: r.transportadora,
        motorista: r.motorista || "-",
        placa: r.placa || "-",
        falhasRota: Number(r.falhas) || 0,
        lidosPainel: pacsRota.length,
        faltantes
      });
    }
  });
  return divergencias;
}

function renderizarBannerDivergencias(containerPai, divergencias) {
  if (!containerPai) return;
  let box = containerPai.querySelector(".alerta-divergencia-ids");
  if (!divergencias || divergencias.length === 0) {
    if (box) box.remove();
    return;
  }
  if (!box) {
    box = document.createElement("div");
    box.className = "alerta-divergencia-ids";
    box.style.cssText = "background:#fffbeb;border:1px solid #f59e0b;border-left:5px solid #d97706;border-radius:8px;padding:12px 14px;margin-bottom:14px;color:#78350f;";
    containerPai.insertBefore(box, containerPai.firstChild);
  }
  const totalFaltantes = divergencias.reduce((acc, d) => acc + d.faltantes, 0);
  const isAdmin = currentProfile?.role === "admin_srj15";

  const itensHtml = divergencias.map(d =>
    '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px dashed #fcd34d;">' +
      '<div><strong>' + d.rota + '</strong> • ' + d.transportadora +
      ' • Motorista: <strong>' + d.motorista + '</strong> (' + d.placa + ')' +
      ' — <span style="color:#b45309;font-weight:700;">' + d.falhasRota + ' falhas na rota vs. ' + d.lidosPainel + ' IDs lidos (faltam ' + d.faltantes + ')</span></div>' +
      (isAdmin ? '<button type="button" class="btn btn-yellow btn-sm" onclick="abrirModalIncluirPacote(\'' + d.rota + '\')">+ Incluir ID faltante</button>' : '') +
    '</div>'
  ).join("");

  box.innerHTML =
    '<div style="font-weight:700;margin-bottom:6px;">⚠️ Divergência de IDs: ' + divergencias.length + ' rota(s) com ' + totalFaltantes + ' pacote(s) não capturado(s)</div>' +
    itensHtml;
}

function renderizarGridRotas(rotas, pacotes) {
  const tbody = document.querySelector("#tabelaRotas tbody");
  const tabela = document.getElementById("tabelaRotas");
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  let lista = rotas;

  if (lista.length === 0 && pacotes.length > 0) {
    const mapR = new Map();
    pacotes.forEach(p => {
      if (!mapR.has(p.rota)) {
        mapR.set(p.rota, {
          rota: p.rota, transportadora: p.transportadora, motorista: p.motorista,
          placa: p.placa, entregues: 0, pendentes: 0, falhas: 0, ds_rota: 0,
          situacao_operacional: "Via Sync", ozh_min: 0, orh_min: 0,
          stem_out_min: 0, is_ambulancia: false
        });
      }
      mapR.get(p.rota).falhas++;
    });
    lista = Array.from(mapR.values());
  }

  const divergencias = obterDivergenciasRotas(lista);
  if (tabela && tabela.parentElement) {
    renderizarBannerDivergencias(tabela.parentElement, divergencias);
  }

  tbody.innerHTML = lista.map((r, idx) => {
    const pacs = pacotes.filter(p => p.rota === r.rota);
    const pacsDiaRota = state.pacotes.filter(p => p.data_ocorrencia === dataAlvo && p.rota === r.rota);
    const faltantes = (Number(r.falhas) || 0) - pacsDiaRota.length;
    const badgeDiv = faltantes > 0
      ? ' <span style="display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;font-size:10px;padding:1px 5px;border-radius:4px;font-weight:700;" title="Faltam ' + faltantes + ' ID(s) nesta rota">-' + faltantes + ' ID</span>'
      : '';

    const orhOk = r.situacao_operacional === "Finalizada" && r.orh_min > 0 && r.orh_min < 520;
    const tempos = (r.ozh_min || r.orh_min)
      ? '<small>OZH: <b>' + formatarMinutosHHMM(r.ozh_min) + '</b> | ORH: <b class="' +
        (orhOk ? 'text-green' : '') + '">' + formatarMinutosHHMM(r.orh_min) +
        '</b><br>Stem: <span class="text-amber">' + formatarMinutosHHMM(r.stem_out_min) + '</span></small>'
      : "-";
    const amb = r.is_ambulancia
      ? '<br><span class="status-pill st-aguardando" style="font-size:10px;">AMBULANCIA</span>' : '';
    const cob = pacs.length > 0
      ? '<button class="btn btn-yellow btn-sm" onclick="abrirModalCobrancaRota(\'' +
        r.rota + '\', \'' + r.transportadora + '\')">Cobrar</button>' : "-";
    const rowsP = pacs.map(p =>
      '<tr><td><strong>' + p.id_pacote + '</strong></td><td>' + p.motivo + '</td>' +
      '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
      p.id_pacote + '\')">Tratar</button></td></tr>'
    ).join("");
    const sub = pacs.length === 0 ? '<p class="text-muted">Nenhum pacote.</p>'
      : '<table class="data-table" style="margin-top:8px; background:#fff;">' +
        '<thead><tr><th>ID Pacote</th><th>Motivo</th><th>Situacao</th><th>Acao</th></tr></thead>' +
        '<tbody>' + rowsP + '</tbody></table>';
    return '<tr style="cursor:pointer;" onclick="toggleDetalhesRota(\'det_' + idx + '\')">' +
      '<td><strong>' + r.rota + '</strong>' + amb + '</td><td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '</td><td>' + (r.placa || "-") + '</td>' +
      '<td class="text-green">' + r.entregues + '</td><td>' + r.pendentes + '</td>' +
      '<td class="' + ((r.falhas > 0 || pacs.length > 0) ? 'text-red' : '') + '">' +
      '<strong>' + Math.max(r.falhas, pacs.length) + '</strong>' + badgeDiv + '</td><td>' + tempos + '</td>' +
      '<td>' + (r.ds_rota ? r.ds_rota + "%" : "-") + '</td><td>' + r.situacao_operacional + '</td>' +
      '<td onclick="event.stopPropagation()">' + cob + '</td></tr>' +
      '<tr id="det_' + idx + '" class="expand-row hidden"><td colspan="11">' +
      '<strong>Pacotes na rota ' + r.rota + ':</strong>' + sub + '</td></tr>';
  }).join("") || '<tr><td colspan="11" class="text-muted">Nenhuma rota.</td></tr>';
}

function renderizarTabelaPacotes(pacotes) {
  const tabela = document.getElementById("tabelaPacotes");
  if (tabela && tabela.parentElement && currentProfile?.role === "admin_srj15") {
    let barra = tabela.parentElement.querySelector(".barra-incluir-pacote");
    if (!barra) {
      barra = document.createElement("div");
      barra.className = "barra-incluir-pacote";
      barra.style.cssText = "display:flex;justify-content:flex-end;margin-bottom:10px;";
      barra.innerHTML = '<button type="button" class="btn btn-primary btn-sm" onclick="abrirModalIncluirPacote()">+ Incluir Pacote Manual</button>';
      tabela.parentElement.insertBefore(barra, tabela);
    }
  }

  const tbody = tabela.querySelector("tbody");
  tbody.innerHTML = pacotes.map(p =>
    '<tr><td>' + p.data_ocorrencia + '</td>' +
    '<td><strong>' + p.rota + '</strong></td>' +
    '<td><code>' + p.id_pacote + '</code></td>' +
    '<td>' + p.motivo + '</td>' +
    '<td>' + (p.motorista || "-") + '<br><small class="text-muted">' + (p.placa || "") + '</small></td>' +
    '<td>' + p.transportadora + '</td>' +
    '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
    '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
    p.id_pacote + '\')">Atualizar</button></td></tr>'
  ).join("") || '<tr><td colspan="8" class="text-muted">Nenhum pacote.</td></tr>';
}

function agruparPacotesPorRota(rotas, listaPacotes) {
  const grupos = new Map();
  listaPacotes.forEach(p => {
    const chave = p.rota + "__" + p.transportadora;
    if (!grupos.has(chave)) {
      const infoRota = rotas.find(r => r.rota === p.rota) || {};
      grupos.set(chave, {
        rota: p.rota,
        transportadora: p.transportadora,
        motorista: p.motorista || infoRota.motorista || "-",
        placa: p.placa || infoRota.placa || "-",
        ds: infoRota.ds_rota ? infoRota.ds_rota + "%" : "-",
        entregues: infoRota.entregues ?? "-",
        pendentes: infoRota.pendentes ?? "-",
        pacotes: []
      });
    }
    grupos.get(chave).pacotes.push(p);
  });
  return Array.from(grupos.values());
}

function montarMensagemWhatsapp(g, tituloExtra) {
  const nl = String.fromCharCode(10);
  const lista = g.pacotes.map(p => "- ID: " + p.id_pacote + " - " + p.motivo).join(nl);
  return [
    "MONITORAMENTO LAST MILE - " + g.transportadora.toUpperCase() + (tituloExtra ? " (" + tituloExtra + ")" : ""), "",
    "Rota: " + g.rota, "Motorista: " + g.motorista,
    "Placa: " + g.placa, "DS da rota: " + g.ds,
    "Entregues: " + g.entregues + " | Pendentes: " + g.pendentes + " | Falhas: " + g.pacotes.length,
    "", "Motivos dos insucessos:", lista, "",
    "Solicitamos o posicionamento sobre a tratativa e previsao de reversao."
  ].join(nl);
}

window.copiarLembreteAguardando = async (rota, transportadora) => {
  const pacs = state.pacotes.filter(p =>
    p.rota === rota && p.transportadora === transportadora &&
    p.situacao !== "Nova falha" && !["Revertido", "Não Revertido"].includes(p.situacao)
  );
  if (pacs.length === 0) return;
  const infoRota = state.rotas.find(r => r.rota === rota) || {};
  const g = {
    rota, transportadora,
    motorista: pacs[0]?.motorista || infoRota.motorista || "-",
    placa: pacs[0]?.placa || infoRota.placa || "-",
    ds: infoRota.ds_rota ? infoRota.ds_rota + "%" : "-",
    entregues: infoRota.entregues ?? "-",
    pendentes: infoRota.pendentes ?? "-",
    pacotes: pacs
  };
  await navigator.clipboard.writeText(montarMensagemWhatsapp(g, "REFORCO DE COBRANCA"));
  alert("Lembrete copiado para o WhatsApp (" + rota + " - " + pacs.length + " pacote(s))!");
};

function renderizarCentralCobrancas(rotas, pacotes) {
  const container = document.getElementById("listaCobrancasAgrupadas");
  container.style.display = "block";

  const divergencias = obterDivergenciasRotas(rotas);
  renderizarBannerDivergencias(container.parentElement, divergencias);

  const novas = pacotes.filter(p => p.situacao === "Nova falha");
  const aguardando = pacotes.filter(p => p.situacao !== "Nova falha" && !["Revertido", "Não Revertido"].includes(p.situacao));

  const gruposNovas = agruparPacotesPorRota(rotas, novas);
  const gruposAguardando = agruparPacotesPorRota(rotas, aguardando);

  const htmlNovas = gruposNovas.map(g =>
    '<div class="cobranca-card" style="border-top:4px solid #dc2626;"><div>' +
    '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">' +
    '<strong>' + g.transportadora + ' - ' + g.rota + '</strong>' +
    '<span class="status-pill st-nova">' + g.pacotes.length + ' nova(s)</span></div>' +
    '<pre>' + montarMensagemWhatsapp(g) + '</pre></div>' +
    '<button class="btn btn-green btn-sm" onclick="abrirModalCobrancaRota(\'' +
    g.rota + '\', \'' + g.transportadora + '\', \'Nova falha\')">Copiar Report WhatsApp</button></div>'
  ).join("") || '<p class="text-muted">Nenhuma nova falha pendente de primeira cobranca.</p>';

  const htmlAguardando = gruposAguardando.map(g => {
    const linhasIds = g.pacotes.map(p => {
      const hora = p.atualizado_em ? new Date(p.atualizado_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
      return '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:5px 0;border-bottom:1px solid #f1f5f9;font-size:12px;">' +
        '<div><code>' + p.id_pacote + '</code> • ' + p.motivo + (hora ? ' <span class="text-muted">(' + hora + ')</span>' : '') + '</div>' +
        '<div style="display:flex;align-items:center;gap:4px;">' + renderBadgeSituacao(p.situacao) +
        '<button type="button" class="btn btn-light btn-sm" style="padding:2px 6px;font-size:11px;" onclick="abrirModalTratativa(\'' + p.id_pacote + '\')">Tratar</button></div>' +
      '</div>';
    }).join("");

    return '<div class="cobranca-card" style="border-top:4px solid #f59e0b;background:#fffdf7;"><div>' +
      '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">' +
      '<strong>' + g.transportadora + ' - ' + g.rota + '</strong>' +
      '<span class="status-pill st-aguardando">' + g.pacotes.length + ' aguardando</span></div>' +
      '<div style="font-size:12px;color:#475569;margin-bottom:8px;">Motorista: <b>' + g.motorista + '</b> | Placa: ' + g.placa + '</div>' +
      '<div style="max-height:175px;overflow-y:auto;margin-bottom:10px;">' + linhasIds + '</div></div>' +
      '<button type="button" class="btn btn-yellow btn-sm" onclick="copiarLembreteAguardando(\'' +
      g.rota + '\', \'' + g.transportadora + '\')">Copiar Lembrete WhatsApp</button></div>';
  }).join("") || '<p class="text-muted">Nenhum pacote aguardando retorno no momento.</p>';

  container.innerHTML =
    '<div style="margin-bottom:24px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;padding-bottom:6px;border-bottom:2px solid #fee2e2;">' +
        '<h4 style="margin:0;color:#991b1b;">1. NOVAS FALHAS A COBRAR (' + novas.length + ' pacote(s) em ' + gruposNovas.length + ' rota(s))</h4>' +
        '<span class="status-pill st-nova">Prioridade de Envio</span>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px;">' + htmlNovas + '</div>' +
    '</div>' +
    '<div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;padding-bottom:6px;border-bottom:2px solid #fef3c7;">' +
        '<h4 style="margin:0;color:#92400e;">2. AGUARDANDO RETORNO DAS TRANSPORTADORAS (' + aguardando.length + ' pacote(s) em ' + gruposAguardando.length + ' rota(s))</h4>' +
        '<span class="status-pill st-aguardando">Acompanhamento WhatsApp</span>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px;">' + htmlAguardando + '</div>' +
    '</div>';

  const tbodyHist = document.querySelector("#tabelaHistoricoCobrancas tbody");
  if (tbodyHist) {
    tbodyHist.innerHTML = state.cobrancas.map(c =>
      '<tr><td>' + new Date(c.data_hora).toLocaleString("pt-BR") + '</td>' +
      '<td><strong>' + c.transportadora + '</strong></td><td>' + c.rota + '</td>' +
      '<td>' + (c.pacotes_incluidos || []).length + ' pacotes</td><td>' + c.gerado_por + '</td>' +
      '<td><span class="status-pill st-revertido">' + c.resultado_envio + '</span></td>' +
      '<td><button class="btn btn-light btn-sm" onclick="verTextoCobranca(\'' +
      c.id + '\')">Ver</button></td></tr>'
    ).join("");
  }
}

window.abrirModalCobrancaRota = (rota, transportadora, modo) => {
  const pacsNovos = state.pacotes.filter(p =>
    p.rota === rota && p.transportadora === transportadora && p.situacao === "Nova falha"
  );
  const pacsAbertos = state.pacotes.filter(p =>
    p.rota === rota && p.transportadora === transportadora &&
    !["Revertido", "Não Revertido"].includes(p.situacao)
  );
  const pacs = (modo === "Nova falha" || pacsNovos.length > 0) ? pacsNovos : pacsAbertos;

  const infoRota = state.rotas.find(r => r.rota === rota) || {};
  cobrancaAtualModal = {
    rota, transportadora,
    motorista: pacs[0]?.motorista || infoRota.motorista || "-",
    placa: pacs[0]?.placa || infoRota.placa || "-",
    ds: infoRota.ds_rota ? infoRota.ds_rota + "%" : "-",
    entregues: infoRota.entregues ?? "-",
    pendentes: infoRota.pendentes ?? "-",
    pacotes: pacs
  };
  document.getElementById("wppModalTitle").innerText =
    "Cobranca - " + transportadora + " (" + rota + " • " + pacs.length + " pacote(s))";
  document.getElementById("wppTextoGerado").value = montarMensagemWhatsapp(cobrancaAtualModal);
  document.getElementById("modalWhatsapp").classList.remove("hidden");
};

(function() {
  const oldBtn = document.getElementById("btnCopiarWppConfirmar");
  if (oldBtn) {
    const newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);
    newBtn.addEventListener("click", async () => {
      if (!cobrancaAtualModal) return;
      const texto = document.getElementById("wppTextoGerado").value;
      await navigator.clipboard.writeText(texto);
      await supabaseClient.from("cobrancas").insert({
        transportadora: cobrancaAtualModal.transportadora, rota: cobrancaAtualModal.rota,
        pacotes_incluidos: cobrancaAtualModal.pacotes.map(p => p.id_pacote),
        conteudo_mensagem: texto, resultado_envio: "Copiado para WhatsApp",
        gerado_por: currentProfile.nome_completo
      });
      const novos = cobrancaAtualModal.pacotes.filter(p => p.situacao === "Nova falha");
      if (novos.length > 0) {
        await supabaseClient.from("pacotes")
          .update({ situacao: "Aguardando retorno", atualizado_em: new Date().toISOString() })
          .in("id_pacote", novos.map(p => p.id_pacote));
        await supabaseClient.from("historico").insert(novos.map(p => ({
          id_pacote: p.id_pacote, rota: p.rota, transportadora: p.transportadora,
          evento: "Cobranca gerada", situacao_anterior: "Nova falha",
          situacao_nova: "Aguardando retorno", funcionario_responsavel: currentProfile.nome_completo,
          observacoes: "Report copiado"
        })));
      }
      fecharModal("modalWhatsapp");
      await carregarTodosDados();
      alert("Mensagem copiada e " + novos.length + " pacote(s) movido(s) para Aguardando retorno!");
    });
  }
})();

window.abrirModalIncluirPacote = (rotaPreSelecionada) => {
  if (currentProfile?.role !== "admin_srj15") return;
  let modal = document.getElementById("modalIncluirPacote");
  if (!modal) {
    const styleTag = document.createElement("style");
    styleTag.textContent = "#modalIncluirPacote:not(.hidden){display:flex !important;}";
    document.head.appendChild(styleTag);

    modal = document.createElement("div");
    modal.id = "modalIncluirPacote";
    modal.className = "modal-backdrop hidden";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML =
      '<div class="modal-card" style="background:#fff;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,0.25);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">' +
          '<h3 style="margin:0;">Incluir Pacote Manualmente</h3>' +
          '<button type="button" class="btn btn-light btn-sm" onclick="fecharModal(\'modalIncluirPacote\')">X</button>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:10px;">' +
          '<div><label style="font-size:12px;font-weight:700;">Rota</label>' +
          '<select id="incRotaSelect" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></select></div>' +
          '<div id="incRotaCustomWrap" class="hidden"><label style="font-size:12px;font-weight:700;">Codigo da Rota</label>' +
          '<input id="incRotaCustom" type="text" placeholder="Ex: B1_AM1" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></div>' +
          '<div><label style="font-size:12px;font-weight:700;">ID do Pacote *</label>' +
          '<input id="incIdPacote" type="text" placeholder="Ex: 48781678134" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></div>' +
          '<div><label style="font-size:12px;font-weight:700;">Motivo do Insucesso *</label>' +
          '<select id="incMotivoSelect" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;">' +
            '<option value="Comprador ausente">Comprador ausente</option>' +
            '<option value="Recusado pelo comprador">Recusado pelo comprador</option>' +
            '<option value="Comércio fechado">Comércio fechado</option>' +
            '<option value="Faltam dados do endereço">Faltam dados do endereço</option>' +
            '<option value="Área inacessível">Área inacessível</option>' +
            '<option value="Pacote de outra área">Pacote de outra área</option>' +
            '<option value="Palavra-chave incorreta">Palavra-chave incorreta</option>' +
            '<option value="Faltante">Faltante</option>' +
            '<option value="Pacote avariado">Pacote avariado</option>' +
            '<option value="O comprador mudou de endereço">O comprador mudou de endereço</option>' +
            '<option value="Fraude">Fraude</option>' +
          '</select></div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
            '<div><label style="font-size:12px;font-weight:700;">Transportadora</label>' +
            '<input id="incTransp" type="text" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></div>' +
            '<div><label style="font-size:12px;font-weight:700;">Placa</label>' +
            '<input id="incPlaca" type="text" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></div>' +
          '</div>' +
          '<div><label style="font-size:12px;font-weight:700;">Motorista</label>' +
          '<input id="incMotorista" type="text" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></div>' +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">' +
            '<button type="button" class="btn btn-light" onclick="fecharModal(\'modalIncluirPacote\')">Cancelar</button>' +
            '<button type="button" id="btnSalvarPacoteManual" class="btn btn-primary">Salvar Pacote</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    document.getElementById("incRotaSelect").addEventListener("change", (e) => {
      const val = e.target.value;
      document.getElementById("incRotaCustomWrap").classList.toggle("hidden", val !== "__OUTRA__");
      const rInfo = state.rotas.find(x => x.rota === val);
      if (rInfo) {
        document.getElementById("incTransp").value = rInfo.transportadora || "";
        document.getElementById("incMotorista").value = rInfo.motorista || "";
        document.getElementById("incPlaca").value = rInfo.placa || "";
      }
    });

    document.getElementById("btnSalvarPacoteManual").addEventListener("click", async () => {
      const selRota = document.getElementById("incRotaSelect").value;
      const rota = (selRota === "__OUTRA__" ? document.getElementById("incRotaCustom").value : selRota).trim().toUpperCase();
      const idPacote = document.getElementById("incIdPacote").value.trim();
      const motivo = document.getElementById("incMotivoSelect").value;
      const transportadora = normalizarTransportadora(document.getElementById("incTransp").value.trim());
      const placa = document.getElementById("incPlaca").value.trim().toUpperCase();
      const motorista = document.getElementById("incMotorista").value.trim();
      const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();

      if (!rota || !idPacote) {
        alert("Informe a Rota e o ID do Pacote.");
        return;
      }
      if (state.pacotes.some(p => p.id_pacote === idPacote)) {
        alert("Este ID de pacote (" + idPacote + ") ja esta cadastrado no painel!");
        return;
      }

      const { error } = await supabaseClient.from("pacotes").insert({
        id_pacote: idPacote,
        data_ocorrencia: dataAlvo,
        rota,
        ordem: "-",
        motivo,
        motorista,
        placa,
        transportadora,
        situacao: "Nova falha"
      });
      if (error) {
        alert("Erro ao salvar pacote: " + error.message);
        return;
      }

      await supabaseClient.from("historico").insert({
        id_pacote: idPacote,
        rota,
        transportadora,
        evento: "Falha incluida manualmente",
        situacao_anterior: "-",
        situacao_nova: "Nova falha",
        funcionario_responsavel: currentProfile.nome_completo,
        observacoes: "Motivo: " + motivo
      });

      fecharModal("modalIncluirPacote");
      await carregarTodosDados();
      alert("Pacote " + idPacote + " incluido com sucesso na rota " + rota + "!");
    });
  }

  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const rotasDia = state.rotas.filter(r => r.data_leitura === dataAlvo);
  const sel = document.getElementById("incRotaSelect");

  const opcoes = rotasDia.map(r => {
    const lidos = state.pacotes.filter(p => p.data_ocorrencia === dataAlvo && p.rota === r.rota).length;
    const falt = (Number(r.falhas) || 0) - lidos;
    const tag = falt > 0 ? " [FALTAM " + falt + " ID]" : "";
    return '<option value="' + r.rota + '">' + r.rota + " - " + r.transportadora + " (" + (r.motorista || "-") + ")" + tag + "</option>";
  });
  opcoes.push('<option value="__OUTRA__">Outra rota (digitar manualmente)</option>');
  sel.innerHTML = opcoes.join("");

  document.getElementById("incIdPacote").value = "";
  if (rotaPreSelecionada && rotasDia.some(r => r.rota === rotaPreSelecionada)) {
    sel.value = rotaPreSelecionada;
  }
  sel.dispatchEvent(new Event("change"));
  modal.classList.remove("hidden");
  setTimeout(() => document.getElementById("incIdPacote").focus(), 100);
};
// === AJUSTE VINCULO ROTAS AMBULANCIA (AMB_) ===
function contarPacotesDaRota(r, pacsDia, rotasSet) {
  const diretos = pacsDia.filter(p => p.rota === r.rota);
  if (diretos.length > 0) return diretos;
  if (r.is_ambulancia || String(r.rota || "").startsWith("AMB_")) {
    return pacsDia.filter(p =>
      !rotasSet.has(p.rota) &&
      ((r.placa && p.placa === r.placa) || (r.motorista && p.motorista === r.motorista))
    );
  }
  return [];
}

function obterDivergenciasRotas(rotas) {
  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt);
  const rotasSet = new Set((rotas || []).map(r => r.rota));
  const divergencias = [];

  (rotas || []).forEach(r => {
    const pacsRota = contarPacotesDaRota(r, pacsDia, rotasSet);
    const faltantes = (Number(r.falhas) || 0) - pacsRota.length;
    if (faltantes > 0) {
      divergencias.push({
        rota: r.rota,
        transportadora: r.transportadora,
        motorista: r.motorista || "-",
        placa: r.placa || "-",
        falhasRota: Number(r.falhas) || 0,
        lidosPainel: pacsRota.length,
        faltantes
      });
    }
  });
  return divergencias;
}

function renderizarGridRotas(rotas, pacotes) {
  const tbody = document.querySelector("#tabelaRotas tbody");
  const tabela = document.getElementById("tabelaRotas");
  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt);
  let lista = rotas;

  if (lista.length === 0 && pacotes.length > 0) {
    const mapR = new Map();
    pacotes.forEach(p => {
      if (!mapR.has(p.rota)) {
        mapR.set(p.rota, {
          rota: p.rota, transportadora: p.transportadora, motorista: p.motorista,
          placa: p.placa, entregues: 0, pendentes: 0, falhas: 0, ds_rota: 0,
          situacao_operacional: "Via Sync", ozh_min: 0, orh_min: 0,
          stem_out_min: 0, is_ambulancia: false
        });
      }
      mapR.get(p.rota).falhas++;
    });
    lista = Array.from(mapR.values());
  }

  const rotasSet = new Set(lista.map(r => r.rota));
  const divergencias = obterDivergenciasRotas(lista);
  if (tabela && tabela.parentElement) {
    renderizarBannerDivergencias(tabela.parentElement, divergencias);
  }

  tbody.innerHTML = lista.map((r, idx) => {
    const pacsDiaRota = contarPacotesDaRota(r, pacsDia, rotasSet);
    const idsRota = new Set(pacsDiaRota.map(p => p.id_pacote));
    const pacs = pacotes.filter(p => p.rota === r.rota || idsRota.has(p.id_pacote));
    const faltantes = (Number(r.falhas) || 0) - pacsDiaRota.length;
    const badgeDiv = faltantes > 0
      ? ' <span style="display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;font-size:10px;padding:1px 5px;border-radius:4px;font-weight:700;" title="Faltam ' + faltantes + ' ID(s) nesta rota">-' + faltantes + ' ID</span>'
      : '';

    const orhOk = r.situacao_operacional === "Finalizada" && r.orh_min > 0 && r.orh_min < 520;
    const tempos = (r.ozh_min || r.orh_min)
      ? '<small>OZH: <b>' + formatarMinutosHHMM(r.ozh_min) + '</b> | ORH: <b class="' +
        (orhOk ? 'text-green' : '') + '">' + formatarMinutosHHMM(r.orh_min) +
        '</b><br>Stem: <span class="text-amber">' + formatarMinutosHHMM(r.stem_out_min) + '</span></small>'
      : "-";
    const amb = r.is_ambulancia
      ? '<br><span class="status-pill st-aguardando" style="font-size:10px;">AMBULANCIA</span>' : '';
    const cob = pacs.length > 0
      ? '<button class="btn btn-yellow btn-sm" onclick="abrirModalCobrancaRota(\'' +
        pacs[0].rota + '\', \'' + r.transportadora + '\')">Cobrar</button>' : "-";
    const rowsP = pacs.map(p =>
      '<tr><td><strong>' + p.id_pacote + '</strong></td><td>' + p.motivo + '</td>' +
      '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
      p.id_pacote + '\')">Tratar</button></td></tr>'
    ).join("");
    const sub = pacs.length === 0 ? '<p class="text-muted">Nenhum pacote.</p>'
      : '<table class="data-table" style="margin-top:8px; background:#fff;">' +
        '<thead><tr><th>ID Pacote</th><th>Motivo</th><th>Situacao</th><th>Acao</th></tr></thead>' +
        '<tbody>' + rowsP + '</tbody></table>';
    return '<tr style="cursor:pointer;" onclick="toggleDetalhesRota(\'det_' + idx + '\')">' +
      '<td><strong>' + r.rota + '</strong>' + amb + '</td><td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '</td><td>' + (r.placa || "-") + '</td>' +
      '<td class="text-green">' + r.entregues + '</td><td>' + r.pendentes + '</td>' +
      '<td class="' + ((r.falhas > 0 || pacs.length > 0) ? 'text-red' : '') + '">' +
      '<strong>' + Math.max(r.falhas, pacs.length) + '</strong>' + badgeDiv + '</td><td>' + tempos + '</td>' +
      '<td>' + (r.ds_rota ? r.ds_rota + "%" : "-") + '</td><td>' + r.situacao_operacional + '</td>' +
      '<td onclick="event.stopPropagation()">' + cob + '</td></tr>' +
      '<tr id="det_' + idx + '" class="expand-row hidden"><td colspan="11">' +
      '<strong>Pacotes na rota ' + r.rota + ':</strong>' + sub + '</td></tr>';
  }).join("") || '<tr><td colspan="11" class="text-muted">Nenhuma rota.</td></tr>';
}
// === ETAPA 4: FECHAMENTO DO DIA EM CSV PARA GOOGLE SHEETS ===
(function inicializarFechamentoCSV() {
  function escCsv(valor) {
    return '"' + String(valor ?? "").replace(/\r?\n/g, " ").replace(/"/g, '""') + '"';
  }

  window.fecharDiaGerarPlanilha = async () => {
    if (currentProfile?.role !== "admin_srj15") return;

    const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
    const rotasDia = state.rotas.filter(r => r.data_leitura === dt);
    const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt);

    if (rotasDia.length === 0 && pacsDia.length === 0) {
      alert("Nao ha dados na data " + dt + " para fechar.");
      return;
    }

    const ok = confirm(
      "Deseja gerar o CSV oficial de fechamento do dia " + dt + "?\n\n" +
      "• Rotas analisadas: " + rotasDia.length + "\n" +
      "• Pacotes com insucesso: " + pacsDia.length + "\n\n" +
      "Depois basta importar o arquivo na aba 'Importar' da sua planilha Historico Operacional SRJ15."
    );
    if (!ok) return;

    const btn = document.getElementById("btnFecharDiaPlanilha");
    const txtOrig = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = "Gerando CSV...";
    }

    try {
      const agoraBR = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
      const dataBR = dt.split("-").reverse().join("/");

      const entreguesDia = rotasDia.reduce((s, r) => s + (Number(r.entregues) || 0), 0);
      const pendentesDia = rotasDia.reduce((s, r) => s + (Number(r.pendentes) || 0), 0);
      const falhasDia = rotasDia.reduce((s, r) => s + (Number(r.falhas) || 0), 0);
      const totalPacDia = entreguesDia + pendentesDia + falhasDia;
      const dsRealDia = totalPacDia > 0
        ? ((entreguesDia / totalPacDia) * 100).toFixed(2).replace(".", ",") + "%"
        : "0,00%";

      const cabecalho = [
        "Data", "Ciclo", "Rota", "Transportadora", "Motorista", "Placa",
        "ID Pacote", "Motivo Insucesso", "Situacao Final",
        "Entregues Rota", "Pendentes Rota", "Falhas Rota",
        "DS Rota (%)", "DS Real Dia (%)", "Fechado Por", "Fechado Em"
      ];

      const linhas = pacsDia.map(p => {
        const rInfo = rotasDia.find(r => r.rota === p.rota)
          || rotasDia.find(r => (r.is_ambulancia || String(r.rota || "").startsWith("AMB_")) && ((r.placa && r.placa === p.placa) || (r.motorista && r.motorista === p.motorista)))
          || {};
        const ciclo = (String(p.rota || "").match(/_(AM\d*|PM\d*|SD\d*)/i)?.[1] || "-").toUpperCase();
        const dsRotaFmt = rInfo.ds_rota ? String(rInfo.ds_rota).replace(".", ",") + "%" : "-";

        return [
          dataBR,
          ciclo,
          p.rota || "",
          p.transportadora || rInfo.transportadora || "",
          p.motorista || rInfo.motorista || "",
          p.placa || rInfo.placa || "",
          String(p.id_pacote || ""),
          p.motivo || "",
          p.situacao || "",
          rInfo.entregues ?? "-",
          rInfo.pendentes ?? "-",
          rInfo.falhas ?? "-",
          dsRotaFmt,
          dsRealDia,
          currentProfile.nome_completo,
          agoraBR
        ].map(escCsv).join(",");
      });

      const csvConteudo = "\uFEFF" + [cabecalho.map(escCsv).join(","), ...linhas].join("\r\n");
      const blob = new Blob([csvConteudo], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Fechamento_SRJ15_" + dt + ".csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      await supabaseClient.from("historico").insert({
        id_pacote: "FECHAMENTO_" + dt,
        rota: "TODAS",
        transportadora: "SRJ15",
        evento: "Fechamento diario CSV exportado",
        situacao_anterior: "-",
        situacao_nova: "DS " + dsRealDia,
        funcionario_responsavel: currentProfile.nome_completo,
        observacoes: rotasDia.length + " rotas | " + pacsDia.length + " falhas exportadas em CSV"
      });
    } catch (err) {
      alert("Erro ao gerar CSV de fechamento: " + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = txtOrig;
      }
    }
  };

  setInterval(() => {
    if (!currentProfile || currentProfile.role !== "admin_srj15") return;
    const existente = document.getElementById("btnFecharDiaPlanilha");
    if (existente) {
      existente.onclick = window.fecharDiaGerarPlanilha;
      return;
    }

    const btnExcel = Array.from(document.querySelectorAll("button"))
      .find(b => b.textContent.includes("Exportar Excel"));
    if (!btnExcel || !btnExcel.parentElement) return;

    const btnFechar = document.createElement("button");
    btnFechar.type = "button";
    btnFechar.id = "btnFecharDiaPlanilha";
    btnFechar.className = "btn btn-green btn-sm";
    btnFechar.innerHTML = "📊 Fechar Dia (Planilha)";
    btnFechar.onclick = window.fecharDiaGerarPlanilha;
    btnExcel.insertAdjacentElement("afterend", btnFechar);
  }, 1000);
})();
// === ADICIONAR MOTIVO "NAO VISITADO" + MOTIVOS DINAMICOS NO MODAL MANUAL ===
(function() {
  const originalAbrir = window.abrirModalIncluirPacote;
  if (typeof originalAbrir !== "function") return;

  window.abrirModalIncluirPacote = (rotaPreSelecionada) => {
    originalAbrir(rotaPreSelecionada);

    const sel = document.getElementById("incMotivoSelect");
    if (!sel) return;

    const padroes = [
      "Não visitado",
      "Comprador ausente",
      "Recusado pelo comprador",
      "Comércio fechado",
      "Faltam dados do endereço",
      "Endereço incorreto",
      "Área inacessível",
      "Pacote de outra área",
      "Palavra-chave incorreta",
      "Faltante",
      "Pacote avariado",
      "O comprador mudou de endereço",
      "Fraude"
    ];

    const dinamicos = (state.pacotes || [])
      .map(p => String(p.motivo || "").trim())
      .filter(Boolean);

    const todos = Array.from(new Set([...padroes, ...dinamicos]));

    sel.innerHTML =
      todos.map(m => '<option value="' + m.replace(/"/g, "&quot;") + '">' + m + '</option>').join("") +
      '<option id="optMotivoCustom" value="__OUTRO__">Outro motivo (digitar)...</option>';

    let customInp = document.getElementById("incMotivoCustom");
    if (!customInp) {
      customInp = document.createElement("input");
      customInp.id = "incMotivoCustom";
      customInp.type = "text";
      customInp.placeholder = "Digite o motivo do insucesso...";
      customInp.className = "hidden";
      customInp.style.cssText = "width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:6px;";
      sel.insertAdjacentElement("afterend", customInp);

      sel.addEventListener("change", () => {
        const isOutro = sel.selectedOptions[0]?.id === "optMotivoCustom";
        customInp.classList.toggle("hidden", !isOutro);
        if (isOutro) customInp.focus();
      });

      customInp.addEventListener("input", () => {
        const opt = document.getElementById("optMotivoCustom");
        if (opt) opt.value = customInp.value.trim() || "__OUTRO__";
      });
    } else {
      customInp.value = "";
      customInp.classList.add("hidden");
    }
  };
})();
// === ETAPA 5: CARD MEDIA PACOTES/HORA + COLUNA PAC/H + ABA DE ALERTAS ===
(function inicializarProdutividadeEAlertas() {
  if (window._etapa5AlertasAtiva) return;
  window._etapa5AlertasAtiva = true;

  const META_PAC_HORA = 5.0;
  const MINUTOS_INATIVIDADE = 30;
  const MAX_STEM_OUT_MIN = 90;

  function obterMapaMovimento(dt) {
    try {
      return JSON.parse(localStorage.getItem("SRJ15_MOV_ROTAS_" + dt) || "{}");
    } catch (_) {
      return {};
    }
  }

  function salvarMapaMovimento(dt, mapa) {
    try {
      localStorage.setItem("SRJ15_MOV_ROTAS_" + dt, JSON.stringify(mapa));
    } catch (_) {}
  }

  function atualizarRastreioRotas(rotas, dt) {
    const mapa = obterMapaMovimento(dt);
    const agora = Date.now();
    let mudou = false;

    (rotas || []).forEach(r => {
      const prog = (Number(r.entregues) || 0) + (Number(r.falhas) || 0);
      const reg = mapa[r.rota];
      if (!reg || reg.prog !== prog) {
        mapa[r.rota] = { prog, ts: agora };
        mudou = true;
      }
    });

    if (mudou) salvarMapaMovimento(dt, mapa);
    return mapa;
  }

  function calcularMinutosEfetivosZona(r) {
    const ozh = Number(r.ozh_min) || 0;
    if (ozh > 0) return ozh;
    const orh = Number(r.orh_min) || 0;
    const stem = Number(r.stem_out_min) || 0;
    return Math.max(0, orh - stem);
  }

  function calcularPacotesPorHora(r) {
    const ent = Number(r.entregues) || 0;
    const minZona = calcularMinutosEfetivosZona(r);
    if (minZona <= 0) return null;
    return ent / (minZona / 60);
  }

  function calcularMinutosSemAtualizacao(r, mapaMov) {
    const prog = (Number(r.entregues) || 0) + (Number(r.falhas) || 0);
    const reg = mapaMov[r.rota];
    let mins = reg ? Math.floor((Date.now() - reg.ts) / 60000) : 0;
    const ozh = Number(r.ozh_min) || 0;
    if (prog === 0 && ozh >= MINUTOS_INATIVIDADE) {
      mins = Math.max(mins, ozh);
    }
    return mins;
  }

  function formatarTempoMinutos(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? (h + "h " + String(m).padStart(2, "0") + "m") : (m + " min");
  }

  function analisarRotasOperacao(rotas, dt) {
    const mapaMov = atualizarRastreioRotas(rotas, dt);
    const taxasValidas = [];
    const inativas = [];
    const baixaPerf = [];

    (rotas || []).forEach(r => {
      const ent = Number(r.entregues) || 0;
      const pend = Number(r.pendentes) || 0;
      const falhas = Number(r.falhas) || 0;
      const stemOut = Number(r.stem_out_min) || 0;
      const minZona = calcularMinutosEfetivosZona(r);
      const pacH = calcularPacotesPorHora(r);
      const finalizada = String(r.situacao_operacional || "").toLowerCase() === "finalizada" || pend === 0;

      if (pacH !== null && minZona >= 15) {
        taxasValidas.push(pacH);
      }

      if (!finalizada && pend > 0) {
        const minsParado = calcularMinutosSemAtualizacao(r, mapaMov);
        const jaIniciou = (ent + falhas) > 0 || minZona > 0;
        const alertaParada = jaIniciou && minsParado >= MINUTOS_INATIVIDADE;
        const alertaStem = stemOut > MAX_STEM_OUT_MIN;

        if (alertaParada || alertaStem) {
          const gravidade = Math.max(alertaParada ? minsParado : 0, alertaStem ? stemOut : 0);
          inativas.push({ ...r, minsParado, stemOut, alertaParada, alertaStem, gravidade, pacH, minZona });
        }

        if (minZona >= 30 && pacH !== null && pacH < META_PAC_HORA) {
          baixaPerf.push({ ...r, pacH, minZona, minsParado });
        }
      }
    });

    inativas.sort((a, b) => b.gravidade - a.gravidade);
    baixaPerf.sort((a, b) => a.pacH - b.pacH);

    const mediaGeral = taxasValidas.length > 0
      ? (taxasValidas.reduce((s, v) => s + v, 0) / taxasValidas.length)
      : null;

    return { mediaGeral, qtdMedidas: taxasValidas.length, inativas, baixaPerf };
  }

  function atualizarCardKpiMedia(analise) {
    let card = document.getElementById("kpiCardMediaPacHora");
    if (!card) {
      const candidatos = Array.from(document.querySelectorAll("div, section"))
        .filter(el => el.children.length >= 2 && el.children.length <= 4 && /DS\s*REAL/i.test(el.innerText || ""));
      const modelo = candidatos.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
      if (!modelo || !modelo.parentElement) return;

      card = modelo.cloneNode(true);
      card.id = "kpiCardMediaPacHora";
      modelo.insertAdjacentElement("afterend", card);
    }

    const textoValor = analise.mediaGeral !== null
      ? analise.mediaGeral.toFixed(1).replace(".", ",") + " /h"
      : "-";
    const corValor = analise.mediaGeral === null
      ? "#334155"
      : (analise.mediaGeral >= META_PAC_HORA ? "#16a34a" : "#dc2626");

    const filhos = Array.from(card.children);
    if (filhos[0]) filhos[0].textContent = "MÉDIA PACOTES / HORA";
    if (filhos[1]) {
      filhos[1].textContent = textoValor;
      filhos[1].style.color = corValor;
    }
    if (filhos[2]) {
      filhos[2].textContent = "Meta: 5,0/h (" + analise.qtdMedidas + " rotas)";
    } else {
      const sub = document.createElement("small");
      sub.style.cssText = "display:block;font-size:11px;color:#64748b;margin-top:2px;";
      sub.textContent = "Meta: 5,0/h (" + analise.qtdMedidas + " rotas)";
      card.appendChild(sub);
    }
  }

  window.copiarAlertaOperacionalWpp = async (tipo, rota) => {
    const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
    const rotasDia = state.rotas.filter(r => r.data_leitura === dt);
    const analise = analisarRotasOperacao(rotasDia, dt);
    const r = (tipo === "inativa" ? analise.inativas : analise.baixaPerf).find(x => x.rota === rota);
    if (!r) return;

    const nl = String.fromCharCode(10);
    const ritmo = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
    let msg = "";

    if (tipo === "inativa") {
      const detalhesTempo = [];
      if (r.alertaStem) {
        detalhesTempo.push("Tempo de deslocamento (Stem Out): " + formatarTempoMinutos(r.stemOut) + " (limite maximo: 1h 30m)");
      }
      if (r.alertaParada) {
        detalhesTempo.push("Tempo sem evolucao na rota: " + formatarTempoMinutos(r.minsParado));
      }
      const tituloAlerta = r.alertaStem && !r.alertaParada
        ? "ALERTA DE MONITORAMENTO - DESLOCAMENTO ACIMA DE 1H30 (" + r.transportadora.toUpperCase() + ")"
        : "ALERTA DE MONITORAMENTO - ROTA INATIVA (" + r.transportadora.toUpperCase() + ")";

      msg = [
        tituloAlerta, "",
        "Rota: " + r.rota,
        "Motorista: " + (r.motorista || "-"),
        "Placa: " + (r.placa || "-"),
        ...detalhesTempo,
        "Entregues: " + (r.entregues || 0) + " | Pendentes: " + (r.pendentes || 0) + " | Falhas: " + (r.falhas || 0), "",
        "Por favor, verificar com o motorista se houve algum imprevisto e nos retornar."
      ].join(nl);
    } else {
      msg = [
        "ALERTA DE PRODUTIVIDADE - ABAIXO DA META (" + r.transportadora.toUpperCase() + ")", "",
        "Rota: " + r.rota,
        "Motorista: " + (r.motorista || "-"),
        "Placa: " + (r.placa || "-"),
        "Ritmo atual: " + ritmo + " (Meta: 5,0 pac/h)",
        "Tempo em rota (OZH): " + formatarTempoMinutos(r.minZona),
        "Entregues: " + (r.entregues || 0) + " | Pendentes: " + (r.pendentes || 0), "",
        "Solicitamos apoio para acelerar a evolucao das entregas."
      ].join(nl);
    }

    await navigator.clipboard.writeText(msg);
    alert("Alerta da rota " + rota + " copiado para o WhatsApp!");
  };

  function garantirAbaAlertas() {
    const btnUsuarios = Array.from(document.querySelectorAll("button, a, div[role='tab']"))
      .find(el => /Usu[aá]rios\s*&\s*Par[aâ]metros/i.test((el.textContent || "").trim()) && el.children.length === 0);
    if (!btnUsuarios || !btnUsuarios.parentElement) return null;

    let btnAlertas = document.getElementById("tabBtnAlertasOperacionais");
    if (!btnAlertas) {
      btnAlertas = btnUsuarios.cloneNode(true);
      btnAlertas.id = "tabBtnAlertasOperacionais";
      btnAlertas.classList.remove("active");
      btnAlertas.removeAttribute("data-tab");
      btnAlertas.removeAttribute("onclick");
      btnAlertas.innerHTML = '🚨 Alertas <span id="badgeAlertasOperacionais" style="display:inline-block;background:#dc2626;color:#fff;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:4px;">0</span>';
      btnUsuarios.parentElement.appendChild(btnAlertas);

      const secoesTabs = Array.from(document.querySelectorAll(".tab-content, [data-tab-panel], main > section, .container > section"))
        .filter(s => s.id !== "painelAlertasOperacionais" && !s.contains(btnUsuarios));
      const containerPai = secoesTabs[0]?.parentElement || btnUsuarios.parentElement.parentElement;

      let painel = document.getElementById("painelAlertasOperacionais");
      if (!painel) {
        painel = document.createElement("div");
        painel.id = "painelAlertasOperacionais";
        painel.className = "hidden";
        painel.style.cssText = "margin-top:16px;";
        containerPai.appendChild(painel);
      }

      btnUsuarios.parentElement.addEventListener("click", (e) => {
        const clicado = e.target.closest("#tabBtnAlertasOperacionais");
        const outroTab = !clicado && e.target.closest("button, a, div[role='tab']");
        if (clicado) {
          e.stopImmediatePropagation();
          Array.from(btnUsuarios.parentElement.children).forEach(b => b.classList.remove("active"));
          btnAlertas.classList.add("active");
          secoesTabs.forEach(s => s.classList.add("hidden"));
          painel.classList.remove("hidden");
          renderizarPainelAlertas();
        } else if (outroTab) {
          btnAlertas.classList.remove("active");
          painel.classList.add("hidden");
        }
      }, true);
    }
    return document.getElementById("painelAlertasOperacionais");
  }

  function renderizarPainelAlertas() {
    const painel = garantirAbaAlertas();
    const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
    const rotasDia = state.rotas.filter(r => r.data_leitura === dt);
    const analise = analisarRotasOperacao(rotasDia, dt);

    atualizarCardKpiMedia(analise);

    const totalAlertas = analise.inativas.length + analise.baixaPerf.length;
    const badge = document.getElementById("badgeAlertasOperacionais");
    if (badge) {
      badge.textContent = String(totalAlertas);
      badge.style.background = totalAlertas > 0 ? "#dc2626" : "#64748b";
    }

    if (!painel) return;

    const linhasInativas = analise.inativas.map(r => {
      const badgesMotivo = [];
      if (r.alertaStem) {
        badgesMotivo.push('<span style="display:inline-block;background:#ffedd5;color:#9a3412;border:1px solid #fb923c;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 2px 2px 0;">Stem Out: ' + formatarTempoMinutos(r.stemOut) + ' (&gt; 90m)</span>');
      }
      if (r.alertaParada) {
        badgesMotivo.push('<span style="display:inline-block;background:#fee2e2;color:#991b1b;border:1px solid #f87171;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 2px 2px 0;">Sem evolucao: ' + formatarTempoMinutos(r.minsParado) + '</span>');
      }

      return '<tr>' +
        '<td><strong>' + r.rota + '</strong></td>' +
        '<td>' + r.transportadora + '</td>' +
        '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
        '<td>' + badgesMotivo.join("<br>") + '</td>' +
        '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
        '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
        '<td class="text-red">' + (r.falhas || 0) + '</td>' +
        '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'inativa\', \'' + r.rota + '\')">Cobrar WhatsApp</button></td>' +
      '</tr>';
    }).join("") || '<tr><td colspan="8" class="text-muted">Nenhuma rota inativa (30+ min sem atualizacao ou Stem Out &gt; 90 min) no momento.</td></tr>';

    const linhasBaixaPerf = analise.baixaPerf.map(r => {
      const pacHFmt = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
      return '<tr>' +
        '<td><strong>' + r.rota + '</strong></td>' +
        '<td>' + r.transportadora + '</td>' +
        '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
        '<td><span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:2px 8px;border-radius:999px;font-weight:700;font-size:12px;">' + pacHFmt + '</span></td>' +
        '<td>' + formatarTempoMinutos(r.minZona) + '</td>' +
        '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
        '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
        '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'perf\', \'' + r.rota + '\')">Alertar WhatsApp</button></td>' +
      '</tr>';
    }).join("") || '<tr><td colspan="8" class="text-muted">Todas as rotas ativas estao performando dentro ou acima da meta de 5,0 pac/h.</td></tr>';

    painel.innerHTML =
      '<div style="background:#fff;border-radius:10px;padding:16px;margin-bottom:18px;box-shadow:0 1px 3px rgba(0,0,0,0.08);border-left:5px solid #dc2626;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
          '<h3 style="margin:0;color:#991b1b;">1. ROTAS INATIVAS (30+ MIN SEM ATUALIZACAO OU STEM OUT &gt; 90 MIN)</h3>' +
          '<span class="status-pill st-nova">' + analise.inativas.length + ' rota(s)</span>' +
        '</div>' +
        '<table class="data-table"><thead><tr>' +
          '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Motivo / Tempo</th><th>Entregues</th><th>Pendentes</th><th>Falhas</th><th>Acao</th>' +
        '</tr></thead><tbody>' + linhasInativas + '</tbody></table>' +
      '</div>' +
      '<div style="background:#fff;border-radius:10px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,0.08);border-left:5px solid #f59e0b;">' +
        '<div style="display:flex;justify-content:space
      // === ETAPA 5: CARD MEDIA PACOTES/HORA + COLUNA PAC/H + ABA DE ALERTAS ===
(function inicializarProdutividadeEAlertas() {
  if (window._etapa5AlertasAtiva) return;
  window._etapa5AlertasAtiva = true;

  const META_PAC_HORA = 5.0;
  const MINUTOS_INATIVIDADE = 30;
  const MAX_STEM_OUT_MIN = 90;

  function obterMapaMovimento(dt) {
    try { return JSON.parse(localStorage.getItem("SRJ15_MOV_ROTAS_" + dt) || "{}"); }
    catch (_) { return {}; }
  }

  function salvarMapaMovimento(dt, mapa) {
    try { localStorage.setItem("SRJ15_MOV_ROTAS_" + dt, JSON.stringify(mapa)); }
    catch (_) {}
  }

  function atualizarRastreioRotas(rotas, dt) {
    const mapa = obterMapaMovimento(dt);
    const agora = Date.now();
    let mudou = false;
    (rotas || []).forEach(r => {
      const prog = (Number(r.entregues) || 0) + (Number(r.falhas) || 0);
      const reg = mapa[r.rota];
      if (!reg || reg.prog !== prog) {
        mapa[r.rota] = { prog, ts: agora };
        mudou = true;
      }
    });
    if (mudou) salvarMapaMovimento(dt, mapa);
    return mapa;
  }

  function calcularMinutosZona(r) {
    const ozh = Number(r.ozh_min) || 0;
    if (ozh > 0) return ozh;
    const orh = Number(r.orh_min) || 0;
    const stem = Number(r.stem_out_min) || 0;
    return Math.max(0, orh - stem);
  }

  function calcularPacotesPorHora(r) {
    const ent = Number(r.entregues) || 0;
    const minZona = calcularMinutosZona(r);
    return minZona > 0 ? ent / (minZona / 60) : null;
  }

  function formatarTempoMin(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? (h + "h " + String(m).padStart(2, "0") + "m") : (m + " min");
  }

  function analisarRotasOperacao(rotas, dt) {
    const mapaMov = atualizarRastreioRotas(rotas, dt);
    const taxasValidas = [];
    const inativas = [];
    const baixaPerf = [];

    (rotas || []).forEach(r => {
      const ent = Number(r.entregues) || 0;
      const pend = Number(r.pendentes) || 0;
      const falhas = Number(r.falhas) || 0;
      const stemOut = Number(r.stem_out_min) || 0;
      const minZona = calcularMinutosZona(r);
      const pacH = calcularPacotesPorHora(r);
      const finalizada = String(r.situacao_operacional || "").toLowerCase() === "finalizada" || pend === 0;

      if (pacH !== null && minZona >= 15) taxasValidas.push(pacH);

      if (!finalizada && pend > 0) {
        const reg = mapaMov[r.rota];
        let minsParado = reg ? Math.floor((Date.now() - reg.ts) / 60000) : 0;
        const ozh = Number(r.ozh_min) || 0;
        if ((ent + falhas) === 0 && ozh >= MINUTOS_INATIVIDADE) {
          minsParado = Math.max(minsParado, ozh);
        }

        const jaIniciou = (ent + falhas) > 0 || minZona > 0;
        const alertaParada = jaIniciou && minsParado >= MINUTOS_INATIVIDADE;
        const alertaStem = stemOut > MAX_STEM_OUT_MIN;

        if (alertaParada || alertaStem) {
          const gravidade = Math.max(alertaParada ? minsParado : 0, alertaStem ? stemOut : 0);
          inativas.push({ ...r, minsParado, stemOut, alertaParada, alertaStem, gravidade, pacH, minZona });
        }

        if (minZona >= 30 && pacH !== null && pacH < META_PAC_HORA) {
          baixaPerf.push({ ...r, pacH, minZona, minsParado });
        }
      }
    });

    inativas.sort((a, b) => b.gravidade - a.gravidade);
    baixaPerf.sort((a, b) => a.pacH - b.pacH);

    const mediaGeral = taxasValidas.length > 0
      ? (taxasValidas.reduce((s, v) => s + v, 0) / taxasValidas.length)
      : null;

    return { mediaGeral, qtdMedidas: taxasValidas.length, inativas, baixaPerf };
  }

  function atualizarCardKpiMedia(analise) {
    let card = document.getElementById("kpiCardMediaPacHora");
    if (!card) {
      const refCard = document.getElementById("kpiNaoRevertidos")?.closest(".kpi-card")
        || document.querySelector(".kpi-card");
      if (!refCard || !refCard.parentElement) return;

      card = document.createElement("div");
      card.id = "kpiCardMediaPacHora";
      card.className = "kpi-card";
      card.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
          '<span style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;">MÉDIA PACOTES / HORA</span>' +
          '<span style="background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;">Meta 5,0/h</span>' +
        '</div>' +
        '<div id="kpiMediaPacHoraVal" style="font-size:28px;font-weight:800;color:#334155;">-</div>' +
        '<div id="kpiMediaPacHoraSub" style="font-size:12px;color:#64748b;margin-top:4px;">Aguardando rotas em zona</div>';
      refCard.insertAdjacentElement("afterend", card);
    }

    const valEl = document.getElementById("kpiMediaPacHoraVal");
    const subEl = document.getElementById("kpiMediaPacHoraSub");
    if (valEl) {
      valEl.textContent = analise.mediaGeral !== null
        ? analise.mediaGeral.toFixed(1).replace(".", ",") + " /h"
        : "-";
      valEl.style.color = analise.mediaGeral === null
        ? "#334155"
        : (analise.mediaGeral >= META_PAC_HORA ? "#16a34a" : "#dc2626");
    }
    if (subEl) {
      subEl.textContent = "Base: " + analise.qtdMedidas + " rota(s) em zona (OZH)";
    }
  }

  window.copiarAlertaOperacionalWpp = async (tipo, rota) => {
    const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
    const { rotasFiltradas } = obterDadosFiltrados();
    const analise = analisarRotasOperacao(rotasFiltradas, dt);
    const r = (tipo === "inativa" ? analise.inativas : analise.baixaPerf).find(x => x.rota === rota);
    if (!r) return;

    const nl = String.fromCharCode(10);
    const ritmo = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
    let msg = "";

    if (tipo === "inativa") {
      const detalhes = [];
      if (r.alertaStem) detalhes.push("Tempo de deslocamento (Stem Out): " + formatarTempoMin(r.stemOut) + " (limite: 1h 30m)");
      if (r.alertaParada) detalhes.push("Tempo sem evolucao na rota: " + formatarTempoMin(r.minsParado));
      const titulo = r.alertaStem && !r.alertaParada
        ? "ALERTA DE MONITORAMENTO - DESLOCAMENTO ACIMA DE 1H30 (" + r.transportadora.toUpperCase() + ")"
        : "ALERTA DE MONITORAMENTO - ROTA INATIVA (" + r.transportadora.toUpperCase() + ")";

      msg = [
        titulo, "",
        "Rota: " + r.rota,
        "Motorista: " + (r.motorista || "-"),
        "Placa: " + (r.placa || "-"),
        ...detalhes,
        "Entregues: " + (r.entregues || 0) + " | Pendentes: " + (r.pendentes || 0) + " | Falhas: " + (r.falhas || 0), "",
        "Por favor, verificar com o motorista se houve algum imprevisto e nos retornar."
      ].join(nl);
    } else {
      msg = [
        "ALERTA DE PRODUTIVIDADE - ABAIXO DA META (" + r.transportadora.toUpperCase() + ")", "",
        "Rota: " + r.rota,
        "Motorista: " + (r.motorista || "-"),
        "Placa: " + (r.placa || "-"),
        "Ritmo atual: " + ritmo + " (Meta: 5,0 pac/h)",
        "Tempo em rota (OZH): " + formatarTempoMin(r.minZona),
        "Entregues: " + (r.entregues || 0) + " | Pendentes: " + (r.pendentes || 0), "",
        "Solicitamos apoio para acelerar a evolucao das entregas."
      ].join(nl);
    }

    await navigator.clipboard.writeText(msg);
    alert("Alerta da rota " + rota + " copiado para o WhatsApp!");
  };

  function garantirAbaAlertas() {
    const primeiraTab = document.querySelector(".nav-tab");
    const primeiroPainel = document.querySelector(".tab-panel");
    if (!primeiraTab || !primeiroPainel) return null;

    let btnAlertas = document.getElementById("tabBtnAlertasOperacionais");
    if (!btnAlertas) {
      btnAlertas = document.createElement("button");
      btnAlertas.type = "button";
      btnAlertas.id = "tabBtnAlertasOperacionais";
      btnAlertas.className = "nav-tab";
      btnAlertas.dataset.tab = "tabAlertasOperacionais";
      btnAlertas.innerHTML = '🚨 Alertas <span id="badgeAlertasOperacionais" style="display:inline-block;background:#dc2626;color:#fff;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:4px;">0</span>';
      primeiraTab.parentElement.appendChild(btnAlertas);

      const painel = document.createElement("div");
      painel.id = "tabAlertasOperacionais";
      painel.className = "tab-panel";
      primeiroPainel.parentElement.appendChild(painel);

      btnAlertas.addEventListener("click", () => {
        document.querySelectorAll(".nav-tab").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
        btnAlertas.classList.add("active");
        painel.classList.add("active");
        renderizarPainelAlertas();
      });
    }
    return document.getElementById("tabAlertasOperacionais");
  }

  function renderizarPainelAlertas() {
    const painel = garantirAbaAlertas();
    const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
    const { rotasFiltradas } = obterDadosFiltrados();
    const analise = analisarRotasOperacao(rotasFiltradas, dt);

    atualizarCardKpiMedia(analise);

    const totalAlertas = analise.inativas.length + analise.baixaPerf.length;
    const badge = document.getElementById("badgeAlertasOperacionais");
    if (badge) {
      badge.textContent = String(totalAlertas);
      badge.style.background = totalAlertas > 0 ? "#dc2626" : "#64748b";
    }
    if (!painel) return;

    const linhasInativas = analise.inativas.map(r => {
      const tags = [];
      if (r.alertaStem) {
        tags.push('<span style="display:inline-block;background:#ffedd5;color:#9a3412;border:1px solid #fb923c;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 0;">Stem Out: ' + formatarTempoMin(r.stemOut) + ' (&gt; 90m)</span>');
      }
      if (r.alertaParada) {
        tags.push('<span style="display:inline-block;background:#fee2e2;color:#991b1b;border:1px solid #f87171;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 0;">Sem evolucao: ' + formatarTempoMin(r.minsParado) + '</span>');
      }
      return '<tr>' +
        '<td><strong>' + r.rota + '</strong></td>' +
        '<td>' + r.transportadora + '</td>' +
        '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
        '<td>' + tags.join("<br>") + '</td>' +
        '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
        '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
        '<td class="text-red">' + (r.falhas || 0) + '</td>' +
        '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'inativa\', \'' + r.rota + '\')">Cobrar WhatsApp</button></td>' +
      '</tr>';
    }).join("") || '<tr><td colspan="8" class="text-muted">Nenhuma rota inativa (30+ min sem atualizacao ou Stem Out &gt; 90 min) no momento.</td></tr>';

    const linhasBaixaPerf = analise.baixaPerf.map(r => {
      const pacHFmt = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
      return '<tr>' +
        '<td><strong>' + r.rota + '</strong></td>' +
        '<td>' + r.transportadora + '</td>' +
        '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
        '<td><span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:2px 8px;border-radius:999px;font-weight:700;font-size:12px;">' + pacHFmt + '</span></td>' +
        '<td>' + formatarTempoMin(r.minZona) + '</td>' +
        '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
        '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
        '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'perf\', \'' + r.rota + '\')">Alertar WhatsApp</button></td>' +
      '</tr>';
    }).join("") || '<tr><td colspan="8" class="text-muted">Todas as rotas ativas estao performando dentro ou acima da meta de 5,0 pac/h.</td></tr>';

    painel.innerHTML =
      '<div class="card" style="margin-bottom:18px;border-left:5px solid #dc2626;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
          '<h3 style="margin:0;color:#991b1b;">1. ROTAS INATIVAS (30+ MIN SEM ATUALIZACAO OU STEM OUT &gt; 90 MIN)</h3>' +
          '<span class="status-pill st-nova">' + analise.inativas.length + ' rota(s)</span>' +
        '</div>' +
        '<table class="data-table"><thead><tr>' +
          '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Motivo / Tempo</th><th>Entregues</th><th>Pendentes</th><th>Falhas</th><th>Acao</th>' +
        '</tr></thead><tbody>' + linhasInativas + '</tbody></table>' +
      '</div>' +
      '<div class="card" style="border-left:5px solid #f59e0b;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
          '<h3 style="margin:0;color:#92400e;">2. BAIXA PERFORMANCE (ABAIXO DE 5,0 PACOTES / HORA)</h3>' +
          '<span class="status-pill st-aguardando">' + analise.baixaPerf.length + ' rota(s)</span>' +
        '</div>' +
        '<table class="data-table"><thead><tr>' +
          '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Ritmo Atual</th><th>Tempo Zona (OZH)</th><th>Entregues</th><th>Pendentes</th><th>Acao</th>' +
        '</tr></thead><tbody>' + linhasBaixaPerf + '</tbody></table>' +
      '</div>';
  }

  const origRenderGrid = window.renderizarGridRotas;
  if (typeof origRenderGrid === "function") {
    window.renderizarGridRotas = function(rotas, pacotes) {
      origRenderGrid.apply(this, arguments);

      const tabela = document.getElementById("tabelaRotas");
      if (tabela) {
        const trHead = tabela.querySelector("thead tr");
        if (trHead && !trHead.querySelector(".th-pach")) {
          const th = document.createElement("th");
          th.className = "th-pach";
          th.textContent = "PAC/H";
          const thDs = Array.from(trHead.children).find(x => /DS\s*ROTA/i.test(x.textContent || ""));
          if (thDs) trHead.insertBefore(th, thDs);
          else trHead.appendChild(th);
        }

        const linhasPrincipais = Array.from(tabela.querySelectorAll("tbody > tr:not(.expand-row)"));
        linhasPrincipais.forEach((tr, idx) => {
          if (tr.children.length < 10) return;
          const r = (rotas || [])[idx];
          const pacH = r ? calcularPacotesPorHora(r) : null;
          const txt = pacH !== null ? pacH.toFixed(1).replace(".", ",") + "/h" : "-";
          const cor = pacH === null ? "#64748b" : (pacH >= META_PAC_HORA ? "#16a34a" : "#dc2626");

          let td = tr.querySelector(".td-pach");
          if (!td) {
            td = document.createElement("td");
            td.className = "td-pach";
            tr.insertBefore(td, tr.children[8]);
          }
          td.innerHTML = '<strong style="color:' + cor + ';">' + txt + '</strong>';
        });

        tabela.querySelectorAll("tr.expand-row > td").forEach(td => td.setAttribute("colspan", "12"));
      }

      renderizarPainelAlertas();
    };
  }

  setInterval(() => {
    if (!currentProfile || !state?.rotas) return;
    renderizarPainelAlertas();
  }, 15000);
})();
