const SUPABASE_URL = "https://ntfzklmztvqvzmhgfkex.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_jnUnVfOJlHi18NwMPND7aQ_BZ5Ei_4M";
const DEFAULT_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vR2_POOv16BSoK5vzw28ooMo0gfamIUvMuVCoADN5eXXPUNVXm_WD6MFJv1Df2ulxqNT1s4OwZBEQQc/pub?gid=521732410&single=true&output=csv";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const META_PAC_HORA = 5.0;
const META_ORH_MIN = 520; // 08:40h em minutos
const MINUTOS_INATIVIDADE = 30;
const MAX_STEM_OUT_MIN = 90;
const INTERVALO_AUTO_SYNC_MS = 60000;
const STATUS_PACOTES_LISTA = [
  "Nova falha",
  "Aguardando retorno",
  "Em tratativa",
  "Pendente",
  "Reversão alinhada",
  "Revertido",
  "Não Revertido"
];
const MOTIVOS_INSUCESSO_PADRAO = [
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
  "Comprador mudou-se",
  "Fraude",
  "Tentativa de roubo",
  "Aguardando Boletim de Ocorrência",
  "Sinistro",
  "Acidente"
];

let currentUser = null;
let currentProfile = null;
let state = { rotas: [], pacotes: [], historico: [], tratativas: [], cobrancas: [], transportadoras: [], parametros: {} };
let syncIntervalId = null;
let realtimeChannel = null;
let realtimeDebounceTimer = null;
let syncPendenteAposModal = false;
let cobrancaAtualModal = null;
let sortTransp = { campo: "ds", direcao: "asc" };
let sortRotas = { campo: "fal", direcao: "desc" };
let sortPacotes = { campo: "atualizado", direcao: "desc" };
let filtroSituacoesMulti = new Set();
let filtroMotivosMulti = new Set();
let listaMotivosFiltroCache = "";
let pacotesSelecionadosMassa = new Set();
let rotasExpandidas = new Set();
let ultimoResumoAnalitico = null;
let isSyncingDados = false;
let ultimaSincronizacaoTs = 0;

window.name = "SRJ15_PAINEL";

function isUsuarioAdmin() {
  return currentProfile?.role === "admin_srj15";
}

function obterTransportadoraUsuario() {
  if (!currentProfile || isUsuarioAdmin()) return "";
  return normalizarTransportadora(currentProfile.transportadora_nome || "");
}

function temModalAberto() {
  const modais = document.querySelectorAll(".modal-backdrop");
  for (const m of modais) {
    if (!m.classList.contains("hidden")) return true;
  }
  return false;
}

function atualizarIndicadorSyncPainel(statusTexto) {
  let el = document.getElementById("badgeAutoSyncPainel");
  if (!el) {
    const ref = document.getElementById("userRoleBadge");
    if (ref && ref.parentElement) {
      el = document.createElement("span");
      el.id = "badgeAutoSyncPainel";
      el.style.cssText = "display:inline-flex;align-items:center;gap:5px;background:rgba(22,163,74,0.22);color:#dcfce7;border:1px solid rgba(34,197,94,0.45);font-size:11px;padding:3px 9px;border-radius:999px;margin-left:8px;font-weight:700;white-space:nowrap;";
      ref.insertAdjacentElement("afterend", el);
    }
  }
  if (el) {
    el.innerHTML = '<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#22c55e;"></span> ' + statusTexto;
  }
}

function agendarSyncSilencioso() {
  if (!currentProfile) return;
  if (temModalAberto()) {
    syncPendenteAposModal = true;
    return;
  }
  if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
  realtimeDebounceTimer = setTimeout(async () => {
    if (!currentProfile || temModalAberto() || isSyncingDados) return;
    await carregarTodosDados();
  }, 700);
}

function iniciarRealtimePainel() {
  if (realtimeChannel) {
    supabaseClient.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  realtimeChannel = supabaseClient
    .channel("srj15-painel-aovivo")
    .on("postgres_changes", { event: "*", schema: "public", table: "pacotes" }, () => agendarSyncSilencioso())
    .on("postgres_changes", { event: "*", schema: "public", table: "rotas" }, () => agendarSyncSilencioso())
    .on("postgres_changes", { event: "*", schema: "public", table: "tratativas" }, () => agendarSyncSilencioso())
    .subscribe();
}

function iniciarAutoSyncPainel() {
  if (syncIntervalId) clearInterval(syncIntervalId);
  iniciarRealtimePainel();
  syncIntervalId = setInterval(async () => {
    if (!currentProfile || document.hidden || isSyncingDados) return;
    if (temModalAberto()) {
      syncPendenteAposModal = true;
      return;
    }
    await carregarTodosDados();
  }, INTERVALO_AUTO_SYNC_MS);
}

document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !currentProfile || temModalAberto() || isSyncingDados) return;
  if (Date.now() - ultimaSincronizacaoTs >= 15000) {
    await carregarTodosDados();
  }
});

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
  if (error || !perfil) {
    alert("Usuario sem perfil vinculado.");
    await supabaseClient.auth.signOut();
    return;
  }
  currentProfile = perfil;
  document.getElementById("loginScreen").classList.add("hidden");
  document.getElementById("appContainer").classList.remove("hidden");

  const isAdmin = isUsuarioAdmin();
  const transpNome = obterTransportadoraUsuario();

  document.getElementById("userRoleBadge").innerText = isAdmin
    ? "GESTAO SRJ15 (" + perfil.nome_completo + ")"
    : transpNome.toUpperCase() + " (" + perfil.nome_completo + ")";
  document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !isAdmin));

  if (!isAdmin) {
    document.getElementById("grupoFiltroTransp").classList.add("hidden");
    const statusBar = document.getElementById("syncStatusBar");
    if (statusBar) statusBar.innerText = "Acesso isolado: " + transpNome;

    const cardRanking = document.getElementById("tabelaTransportadoras")?.closest(".card")
      || document.getElementById("tabelaTransportadoras")?.parentElement;
    if (cardRanking) cardRanking.classList.add("hidden");

    const painelHist = document.getElementById("tabelaHistorico")?.closest(".tab-panel");
    if (painelHist) {
      painelHist.classList.add("hidden");
      const btnTabHist = document.querySelector('.nav-tab[data-tab="' + painelHist.id + '"]');
      if (btnTabHist) btnTabHist.classList.add("hidden");
    }

    const cardDs = document.getElementById("kpiDsReal")?.closest(".kpi-card");
    if (cardDs) {
      cardDs.querySelectorAll("span, div, h4, p").forEach(el => {
        if (el.children.length === 0 && el.textContent.trim().startsWith("DS REAL")) {
          el.textContent = "DS REAL - " + transpNome.toUpperCase();
        }
      });
    }
  }

  await carregarTodosDados();
  iniciarAutoSyncPainel();
}

document.getElementById("btnSair").addEventListener("click", async () => {
  if (syncIntervalId) clearInterval(syncIntervalId);
  if (realtimeChannel) supabaseClient.removeChannel(realtimeChannel);
  await supabaseClient.auth.signOut();
  location.reload();
});

function quebrarLinhasTexto(t) {
  return t.split(String.fromCharCode(10)).map(l => l.replace(String.fromCharCode(13), ""));
}

function dividirLinhaCsv(linha) {
  const res = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i];
    if (ch === '"') inQ = !inQ;
    else if (ch === "," && !inQ) { res.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  res.push(cur.trim());
  return res;
}

async function sincronizarBaseTesteCSV() {
  if (!isUsuarioAdmin()) return;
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
        const motCsvLimpo = isMotivoTransferido(p.motivo) ? p.motivo : normalizarMotivo(p.motivo);
        novos.push({ id_pacote: p.id_pacote, data_ocorrencia: p.data_ocorrencia, rota: p.rota, ordem: "-", motivo: motCsvLimpo, motorista: p.motorista, placa: p.placa, transportadora: p.transportadora, situacao: "Nova falha" });
        hist.push({ id_pacote: p.id_pacote, rota: p.rota, transportadora: p.transportadora, evento: "Nova falha identificada", situacao_anterior: "-", situacao_nova: "Nova falha", funcionario_responsavel: "Sync Automatico", observacoes: "Motivo: " + motCsvLimpo });
      }
    });
    if (novos.length > 0) {
      await supabaseClient.from("pacotes").upsert(novos, { onConflict: "id_pacote" });
      await supabaseClient.from("historico").insert(hist);
      await carregarTodosDados();
    }
    statusEl.innerText = "Sincronizado (" + new Date().toLocaleTimeString("pt-BR") + ") | Base Teste: " + pacotesPlanilha.length + " registros (+" + novos.length + " novos)";
  } catch (err) {
    statusEl.innerText = "Base Teste: " + err.message;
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

function extrairRotasDoTextoLogistics(texto, dataAlvo) {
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

    let transpBruta = "";
    let placa = "";
    const idxPonto = blocoLinhas.findIndex((l, idx) => idx > 0 && idx < 6 && l === "·");
    if (idxPonto > 0) {
      transpBruta = blocoLinhas[idxPonto - 1] || "";
      placa = blocoLinhas[idxPonto + 1] || "";
    } else if (blocoLinhas[1] && blocoLinhas[1].includes("·")) {
      const pT = blocoLinhas[1].split("·").map(s => s.trim());
      transpBruta = pT[0] || "";
      placa = pT[1] || "";
    }
    const transportadora = normalizarTransportadora(transpBruta);

    let rotaCodigo = "";
    let ciclo = "";
    if (isAmb) {
      contAmb++;
      rotaCodigo = "AMB_" + (placa || contAmb);
      ciclo = "AMBULANCIA";
    } else {
      rotaCodigo = linhaTitulo.split("· #")[0].trim().toUpperCase();
      ciclo = rotaCodigo.includes("_") ? rotaCodigo.split("_")[1] : "";
    }

    let motorista = "";
    const idxSrj = blocoLinhas.findIndex(l => l.startsWith("SRJ15"));
    if (idxSrj !== -1) {
      for (let j = idxSrj + 1; j < Math.min(blocoLinhas.length, idxSrj + 5); j++) {
        const cand = blocoLinhas[j];
        if (cand !== "·" && cand !== "AM1" && cand !== "PM1" && cand !== "MLP") {
          motorista = cand;
          break;
        }
      }
    }

    const linhaResumo = blocoLinhas.find(l => l.includes("pendente") && l.includes("bem-sucedido")) || blocoTexto;
    const pend = extrairNumeroAntesDe(linhaResumo, "pendente");
    const fal = linhaResumo.toLowerCase().includes("com falha")
      ? extrairNumeroAntesDe(linhaResumo, "com falha")
      : extrairNumeroAntesDe(linhaResumo, "falha");
    const ent = extrairNumeroAntesDe(linhaResumo, "bem-sucedido");
    const total = pend + fal + ent;
    const ds = total > 0 ? Number(((ent / total) * 100).toFixed(2)) : 0;

    const ozhMin = extrairHorarioBloco(blocoLinhas, "OZH");
    const orhMin = extrairHorarioBloco(blocoLinhas, "ORH");
    const stemOutMin = (orhMin > 0 && ozhMin > 0 && orhMin >= ozhMin) ? (orhMin - ozhMin) : 0;
    const situacaoOp = (blocoTexto.toLowerCase().includes("finalizada") || blocoTexto.toLowerCase().includes("conclu")) ? "Finalizada" : "Em andamento";

    mapaRotas.set(rotaCodigo, {
      data_leitura: dataAlvo,
      base: "SRJ15",
      rota: rotaCodigo,
      ciclo,
      transportadora,
      motorista,
      placa,
      total_pacotes: total,
      entregues: ent,
      pendentes: pend,
      falhas: fal,
      ds_rota: ds,
      situacao_operacional: situacaoOp,
      ozh_min: ozhMin,
      orh_min: orhMin,
      stem_out_min: stemOutMin,
      is_ambulancia: isAmb,
      ultima_atualizacao: new Date().toISOString()
    });
  }
  return Array.from(mapaRotas.values());
}

document.getElementById("btnProcessarColagem").addEventListener("click", async () => {
  if (!isUsuarioAdmin()) return;
  const texto = (document.getElementById("textoColadoLogistics").value || "").trim();
  if (!texto) return;

  if (texto.startsWith("{") && texto.includes('"SRJ15_SYNC_PAYLOAD"')) {
    try {
      const obj = JSON.parse(texto);
      const res = await aplicarPacoteSyncLogistics(obj);
      if (!res.ok) { alert("Erro: " + res.erro); return; }
      fecharModal("modalColarRotas");
      document.getElementById("textoColadoLogistics").value = "";
      alert("Sincronizado! " + res.rotas + " rotas e +" + res.novosPacotes + " novos insucessos.");
    } catch (err) {
      alert("JSON invalido: " + err.message);
    }
    return;
  }

  if (/\d{2}\/\d{2}\/\d{4}\t/.test(texto) && !texto.includes("bem-sucedido")) {
    alert("Voce colou linhas de planilha! Este botao e apenas para a tela geral do Logistics (Ctrl+A na aba Todas as rotas).");
    return;
  }

  const hojeISO = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const rotasExtraidas = extrairRotasDoTextoLogistics(texto, hojeISO);
  if (rotasExtraidas.length === 0) {
    alert("Nenhuma rota identificada.");
    return;
  }
  const { error } = await supabaseClient.from("rotas").upsert(rotasExtraidas, { onConflict: "data_leitura,base,rota" });
  if (error) {
    alert("Erro ao salvar rotas: " + error.message);
    return;
  }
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
      if (!isNaN(parseInt(p[0], 10)) && !isNaN(parseInt(p[1], 10))) {
        return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
      }
    }
  }
  return 0;
}

async function aplicarPacoteSyncLogistics(payload) {
  if (!isUsuarioAdmin()) return { ok: false, erro: "Apenas gestao" };
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  let qtdRotas = 0;
  let qtdNovos = 0;

  if (payload.textoRotas && payload.textoRotas.trim()) {
    const rotasExtraidas = extrairRotasDoTextoLogistics(payload.textoRotas, dataAlvo);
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
      const motivoBruto = (item.motivo || "").toString().trim();
      const itemIsTransf = isMotivoTransferido(motivoBruto);
      const motivoLimpo = itemIsTransf ? motivoBruto : normalizarMotivo(motivoBruto || "Motivo não informado");
      const existente = mapEx[idPac];

      if (!existente) {
        novos.push({
          id_pacote: idPac,
          data_ocorrencia: dataAlvo,
          rota: item.rota || "",
          ordem: "-",
          motivo: motivoLimpo,
          motorista: item.motorista || "",
          placa: item.placa || "",
          transportadora: transpNorm,
          situacao: "Nova falha"
        });
        if (!itemIsTransf) {
          hist.push({
            id_pacote: idPac,
            rota: item.rota || "",
            transportadora: transpNorm,
            evento: "Nova falha identificada",
            situacao_anterior: "-",
            situacao_nova: "Nova falha",
            funcionario_responsavel: "Robo Logistics",
            observacoes: "Motivo: " + motivoLimpo
          });
          qtdNovos++;
        }
      } else if (!itemIsTransf && (isMotivoTransferido(existente.motivo) || existente.data_ocorrencia !== dataAlvo)) {
        const eraTransf = isMotivoTransferido(existente.motivo);
        await supabaseClient.from("pacotes").update({
          data_ocorrencia: dataAlvo,
          rota: item.rota || existente.rota || "",
          motivo: motivoLimpo,
          motorista: item.motorista || existente.motorista || "",
          placa: item.placa || existente.placa || "",
          transportadora: transpNorm || existente.transportadora,
          situacao: "Nova falha",
          atualizado_em: new Date().toISOString()
        }).eq("id_pacote", idPac);

        hist.push({
          id_pacote: idPac,
          rota: item.rota || existente.rota || "",
          transportadora: transpNorm || existente.transportadora,
          evento: eraTransf ? "Falha apos transferencia (Robo)" : "Reincidencia de falha (Robo)",
          situacao_anterior: eraTransf ? ("Transferred (" + (existente.rota || "-") + ")") : (existente.situacao + " (" + existente.data_ocorrencia + ")"),
          situacao_nova: "Nova falha",
          funcionario_responsavel: "Robo Logistics",
          observacoes: "Nova rota: " + (item.rota || "-") + " | Motivo: " + motivoLimpo
        });
        qtdNovos++;
      } else if (!itemIsTransf && existente.motivo === "Motivo não informado" && motivoLimpo !== "Motivo não informado") {
        await supabaseClient.from("pacotes").update({ motivo: motivoLimpo }).eq("id_pacote", idPac);
      }
    }

    if (novos.length > 0) {
      const { error: errP } = await supabaseClient.from("pacotes").upsert(novos, { onConflict: "id_pacote" });
      if (errP) return { ok: false, erro: errP.message };
    }
    if (hist.length > 0) {
      await supabaseClient.from("historico").insert(hist);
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

async function carregarTodosDados() {
  if (isSyncingDados || !currentProfile) return;
  isSyncingDados = true;
  try {
    const isAdmin = isUsuarioAdmin();
    const transpUser = obterTransportadoraUsuario();

    const dataFiltroCarregar = document.getElementById("filtroData")?.value || obterDataHojeISO();
    let qRotas = supabaseClient.from("rotas").select("*");
    if (!isAdmin) qRotas = qRotas.eq("transportadora", transpUser);
    if (dataFiltroCarregar) qRotas = qRotas.eq("data_leitura", dataFiltroCarregar);
    qRotas = qRotas.order("falhas", { ascending: false });

    const qPacotes = isAdmin
      ? supabaseClient.from("pacotes").select("*").order("atualizado_em", { ascending: false })
      : supabaseClient.from("pacotes").select("*").eq("transportadora", transpUser).order("atualizado_em", { ascending: false });

    const qHist = isAdmin
      ? supabaseClient.from("historico").select("*").order("data_hora", { ascending: false }).limit(1000)
      : Promise.resolve({ data: [] });

    const qTrat = isAdmin
      ? supabaseClient.from("tratativas").select("*").order("data_hora_registro", { ascending: false })
      : supabaseClient.from("tratativas").select("*").eq("transportadora", transpUser).order("data_hora_registro", { ascending: false });

    const qCobr = isAdmin
      ? supabaseClient.from("cobrancas").select("*").order("data_hora", { ascending: false }).limit(100)
      : Promise.resolve({ data: [] });

    const qTransp = isAdmin
      ? supabaseClient.from("transportadoras").select("*").order("nome")
      : supabaseClient.from("transportadoras").select("*").eq("nome", transpUser);

    const [resRotas, resPacotes, resHist, resTrat, resCobr, resTransp, resParam] = await Promise.all([
      qRotas,
      qPacotes,
      qHist,
      qTrat,
      qCobr,
      qTransp,
      supabaseClient.from("parametros").select("*")
    ]);

    state.rotas = resRotas.data || [];
    state.pacotes = resPacotes.data || [];
    state.historico = resHist.data || [];
    state.tratativas = resTrat.data || [];
    state.cobrancas = resCobr.data || [];
    state.transportadoras = resTransp.data || [];
    (resParam.data || []).forEach(p => { state.parametros[p.chave] = p.valor; });
    popularSelectsTransportadoras();
    renderizarTudo();

    ultimaSincronizacaoTs = Date.now();
    const horaFmt = new Date(ultimaSincronizacaoTs).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    atualizarIndicadorSyncPainel("Ao vivo • " + horaFmt);
  } finally {
    isSyncingDados = false;
  }
}

function popularSelectsTransportadoras() {
  const selFiltro = document.getElementById("filtroTransportadora");
  const selCad = document.getElementById("cadTransportadora");
  const isAdmin = isUsuarioAdmin();
  const transpUser = obterTransportadoraUsuario();

  if (!isAdmin) {
    selFiltro.innerHTML = '<option value="' + transpUser + '">' + transpUser + '</option>';
    selFiltro.value = transpUser;
    const justs = obterListaJustificativasNaoRevertido();
  document.getElementById("tratJustificativa").innerHTML =
    justs.map(j => '<option value="' + escaparHtml(j) + '">' + escaparHtml(j) + '</option>').join("");
    return;
  }

  const valorAtual = selFiltro.value;
  const padraoTransp = [
    "A L C Transportes", "Coopmetro", "Decargo", "Deluna",
    "Eco Express", "Hawk Transportes", "M. J. Transportes",
    "On Time Serviços", "Parceiro Spot Solucoes"
  ];
  const setNomes = new Set([
    ...padraoTransp,
    ...state.transportadoras.map(t => t.nome),
    ...state.rotas.map(r => r.transportadora),
    ...state.pacotes.map(p => p.transportadora)
  ]);
  const listaNomes = Array.from(setNomes).filter(n => n && n !== "Nao identificada").sort();

  selFiltro.innerHTML = '<option value="">Todas as transportadoras</option>';
  selCad.innerHTML = "";
  listaNomes.forEach(nome => {
    selFiltro.innerHTML += '<option value="' + nome + '">' + nome + '</option>';
    selCad.innerHTML += '<option value="' + nome + '">' + nome + '</option>';
  });
  selFiltro.value = valorAtual;

  const justs = obterListaJustificativasNaoRevertido();
  document.getElementById("tratJustificativa").innerHTML =
    justs.map(j => '<option value="' + escaparHtml(j) + '">' + escaparHtml(j) + '</option>').join("");
}

function inicializarMultiFiltroSituacao() {
  const selOrig = document.getElementById("filtroSituacao");
  if (!selOrig || document.getElementById("multiFiltroSituacaoWrap")) return;

  selOrig.classList.add("hidden");

  const wrap = document.createElement("div");
  wrap.id = "multiFiltroSituacaoWrap";
  wrap.style.cssText = "position:relative;width:100%;";

  const opcoesHtml = STATUS_PACOTES_LISTA.map(st =>
    '<label style="display:flex;align-items:center;gap:8px;padding:6px 10px;cursor:pointer;font-size:13px;color:#1e293b;border-bottom:1px solid #f1f5f9;">' +
      '<input type="checkbox" class="chk-filtro-sit-multi" value="' + st + '" style="width:15px;height:15px;cursor:pointer;">' +
      '<span>' + st + '</span>' +
    '</label>'
  ).join("");

  wrap.innerHTML =
    '<button type="button" id="btnToggleFiltroSitMulti" style="width:100%;text-align:left;padding:8px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:13px;color:#1e293b;display:flex;justify-content:space-between;align-items:center;cursor:pointer;min-height:38px;">' +
      '<span id="lblFiltroSitMulti" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Todas as situações</span>' +
      '<span style="font-size:11px;color:#64748b;margin-left:6px;">▼</span>' +
    '</button>' +
    '<div id="dropFiltroSitMulti" class="hidden" style="position:absolute;top:calc(100% + 4px);left:0;min-width:230px;width:100%;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 25px rgba(15,23,42,0.15);z-index:1200;overflow:hidden;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:11px;font-weight:700;color:#475569;">' +
        '<span>FILTRAR SITUAÇÕES</span>' +
        '<button type="button" id="btnLimparSitMulti" style="background:none;border:none;color:#2563eb;font-weight:700;cursor:pointer;font-size:11px;padding:0;">Limpar</button>' +
      '</div>' +
      '<div style="max-height:240px;overflow-y:auto;">' + opcoesHtml + '</div>' +
    '</div>';

  selOrig.insertAdjacentElement("afterend", wrap);

  const btnToggle = document.getElementById("btnToggleFiltroSitMulti");
  const drop = document.getElementById("dropFiltroSitMulti");

  btnToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    drop.classList.toggle("hidden");
  });

  drop.addEventListener("click", (e) => e.stopPropagation());

  document.addEventListener("click", () => {
    drop.classList.add("hidden");
  });

  wrap.querySelectorAll(".chk-filtro-sit-multi").forEach(chk => {
    chk.addEventListener("change", () => {
      if (chk.checked) filtroSituacoesMulti.add(chk.value);
      else filtroSituacoesMulti.delete(chk.value);
      atualizarLabelFiltroSitMulti();
      renderizarTudo();
    });
  });

  document.getElementById("btnLimparSitMulti").addEventListener("click", () => {
    filtroSituacoesMulti.clear();
    wrap.querySelectorAll(".chk-filtro-sit-multi").forEach(c => { c.checked = false; });
    atualizarLabelFiltroSitMulti();
    renderizarTudo();
  });
}

function atualizarLabelFiltroSitMulti() {
  const lbl = document.getElementById("lblFiltroSitMulti");
  if (!lbl) return;
  const arr = Array.from(filtroSituacoesMulti);
  if (arr.length === 0) {
    lbl.textContent = "Todas as situações";
    lbl.style.fontWeight = "400";
  } else if (arr.length <= 2) {
    lbl.textContent = arr.join(", ");
    lbl.style.fontWeight = "600";
  } else {
    lbl.textContent = arr[0] + " +" + (arr.length - 1) + " selecionadas";
    lbl.style.fontWeight = "600";
  }
}

function inicializarMultiFiltroMotivo() {
  const selSit = document.getElementById("filtroSituacao");
  if (!selSit || document.getElementById("grupoFiltroMotivo")) return;

  const grupoSit = selSit.parentElement;
  if (!grupoSit || !grupoSit.parentElement) return;

  const paiFiltros = grupoSit.parentElement;
  if (getComputedStyle(paiFiltros).display === "flex") {
    paiFiltros.style.flexWrap = "wrap";
  }

  const grupoMot = document.createElement("div");
  grupoMot.id = "grupoFiltroMotivo";
  grupoMot.className = grupoSit.className;
  grupoMot.style.minWidth = "175px";

  const lblSit = grupoSit.querySelector("label");
  const lblMot = document.createElement("label");
  if (lblSit && lblSit.className) lblMot.className = lblSit.className;
  lblMot.textContent = "Motivo Insucesso";
  lblMot.setAttribute("for", "btnToggleFiltroMotMulti");
  grupoMot.appendChild(lblMot);

  const wrap = document.createElement("div");
  wrap.id = "multiFiltroMotivoWrap";
  wrap.style.cssText = "position:relative;width:100%;";
  wrap.innerHTML =
    '<button type="button" id="btnToggleFiltroMotMulti" style="width:100%;text-align:left;padding:8px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:13px;color:#1e293b;display:flex;justify-content:space-between;align-items:center;cursor:pointer;min-height:38px;">' +
      '<span id="lblFiltroMotMulti" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Todos os motivos</span>' +
      '<span style="font-size:11px;color:#64748b;margin-left:6px;">\u25BC</span>' +
    '</button>' +
    '<div id="dropFiltroMotMulti" class="hidden" style="position:absolute;top:calc(100% + 4px);left:0;min-width:250px;width:100%;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 25px rgba(15,23,42,0.15);z-index:1200;overflow:hidden;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:11px;font-weight:700;color:#475569;">' +
        '<span>FILTRAR MOTIVOS</span>' +
        '<button type="button" id="btnLimparMotMulti" style="background:none;border:none;color:#2563eb;font-weight:700;cursor:pointer;font-size:11px;padding:0;">Limpar</button>' +
      '</div>' +
      '<div id="listaOpcoesMotMulti" style="max-height:260px;overflow-y:auto;"></div>' +
    '</div>';

  grupoMot.appendChild(wrap);
  grupoSit.insertAdjacentElement("afterend", grupoMot);

  const btnToggle = document.getElementById("btnToggleFiltroMotMulti");
  const drop = document.getElementById("dropFiltroMotMulti");

  btnToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("dropFiltroSitMulti")?.classList.add("hidden");
    drop.classList.toggle("hidden");
  });

  drop.addEventListener("click", (e) => e.stopPropagation());

  document.addEventListener("click", () => {
    drop.classList.add("hidden");
  });

  document.getElementById("btnLimparMotMulti").addEventListener("click", () => {
    filtroMotivosMulti.clear();
    wrap.querySelectorAll(".chk-filtro-mot-multi").forEach(c => { c.checked = false; });
    atualizarLabelFiltroMotivoMulti();
    renderizarTudo();
  });

  atualizarOpcoesMultiFiltroMotivo();
}

function atualizarOpcoesMultiFiltroMotivo() {
  const container = document.getElementById("listaOpcoesMotMulti");
  if (!container) return;

  const basePadrao = MOTIVOS_INSUCESSO_PADRAO;
  const setMots = new Set([...basePadrao, "Motivo n\u00e3o informado"]);

  const lista = Array.from(setMots).filter(Boolean).sort((a, b) => a.localeCompare(b, "pt-BR"));
  const assinatura = lista.join("||");
  if (assinatura === listaMotivosFiltroCache) return;
  listaMotivosFiltroCache = assinatura;

  container.innerHTML = lista.map(mot => {
    const chk = filtroMotivosMulti.has(mot) ? " checked" : "";
    return '<label style="display:flex;align-items:center;gap:8px;padding:6px 10px;cursor:pointer;font-size:13px;color:#1e293b;border-bottom:1px solid #f1f5f9;">' +
      '<input type="checkbox" class="chk-filtro-mot-multi" value="' + escaparHtml(mot) + '"' + chk + ' style="width:15px;height:15px;cursor:pointer;">' +
      '<span>' + escaparHtml(mot) + '</span>' +
    '</label>';
  }).join("");

  container.querySelectorAll(".chk-filtro-mot-multi").forEach(chk => {
    chk.addEventListener("change", () => {
      if (chk.checked) filtroMotivosMulti.add(chk.value);
      else filtroMotivosMulti.delete(chk.value);
      atualizarLabelFiltroMotivoMulti();
      renderizarTudo();
    });
  });

  atualizarLabelFiltroMotivoMulti();
}


function atualizarLabelFiltroMotivoMulti() {
  const lbl = document.getElementById("lblFiltroMotMulti");
  if (!lbl) return;
  const arr = Array.from(filtroMotivosMulti);
  if (arr.length === 0) {
    lbl.textContent = "Todos os motivos";
    lbl.style.fontWeight = "400";
  } else if (arr.length === 1) {
    lbl.textContent = arr[0];
    lbl.style.fontWeight = "600";
  } else {
    lbl.textContent = arr[0] + " +" + (arr.length - 1);
    lbl.style.fontWeight = "600";
  }
}

function isMotivoTransferido(raw) {
  const k = (raw || "").toString().trim().toLowerCase();
  return k === "transferred" || k === "transferido" || k.includes("transferred");
}

function normalizarMotivo(raw) {
  const k = (raw || "").toString().trim().toLowerCase();
  if (!k || k === "motivo n\u00e3o informado" || k === "motivo nao informado" || k === "null" || k === "-") return "Motivo n\u00e3o informado";
  const exato = MOTIVOS_INSUCESSO_PADRAO.find(m => m.toLowerCase() === k);
  if (exato) return exato;
  if (k.includes("estabelecimento fechado") || k.includes("com\u00e9rcio fechado") || k.includes("comercio fechado")) return "Com\u00e9rcio fechado";
  if (k.includes("ningu\u00e9m no endere\u00e7o") || k.includes("ninguem no endereco") || k.includes("comprador ausente")) return "Comprador ausente";
  if (k.includes("\u00e1rea inacess\u00edvel") || k.includes("area inacessivel")) return "\u00c1rea inacess\u00edvel";
  if (k.includes("buyer_moved") || k.includes("mudou")) return "Comprador mudou-se";
  if (k.includes("recusado")) return "Recusado pelo comprador";
  if (k.includes("outra \u00e1rea") || k.includes("outra area")) return "Pacote de outra \u00e1rea";
  if (k.includes("n\u00e3o visitado") || k.includes("nao visitado")) return "N\u00e3o visitado";
  if (k.includes("palavra-chave") || k.includes("palavra chave")) return "Palavra-chave incorreta";
  if (k.includes("faltam dados")) return "Faltam dados do endere\u00e7o";
  if (k.includes("endere\u00e7o incorreto") || k.includes("endereco incorreto")) return "Endere\u00e7o incorreto";
  if (k.includes("perdido") || k === "faltante") return "Faltante";
  if (k.includes("damaged") || k.includes("avariado")) return "Pacote avariado";
  if (k.includes("tentativa de roubo") || k.includes("roubo")) return "Tentativa de roubo";
  if (k.includes("boletim de ocorr\u00eancia") || k.includes("boletim de ocorrencia") || k === "b.o" || k === "bo") return "Aguardando Boletim de Ocorr\u00eancia";
  if (k.includes("sinistro")) return "Sinistro";
  if (k.includes("acidente")) return "Acidente";
  if (k.includes("blocked") || k.includes("fraude")) return "Fraude";
  return "Motivo n\u00e3o informado";
}

function obterListaJustificativasNaoRevertido() {
  const rawParam = state.parametros.JUSTIFICATIVAS_NAO_REVERTIDO ||
    "Cliente nao localizado|Cliente recusou|Endereco incorreto|Area de risco|Prazo expirado|Outro motivo";
  const baseParam = rawParam.split("|").map(j => j.trim()).filter(Boolean);
  const vistos = new Set();
  const lista = [];
  [...MOTIVOS_INSUCESSO_PADRAO, ...baseParam].forEach(item => {
    const chave = item.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    if (!vistos.has(chave)) {
      vistos.add(chave);
      lista.push(item);
    }
  });
  return lista;
}


function obterDadosFiltrados() {
  state.pacotes.forEach(p => {
    if (!isMotivoTransferido(p.motivo)) p.motivo = normalizarMotivo(p.motivo);
  });

  const isAdmin = isUsuarioAdmin();
  const dataF = document.getElementById("filtroData").value;
  const cicloF = document.getElementById("filtroCiclo").value;
  const transpF = isAdmin
    ? document.getElementById("filtroTransportadora").value
    : obterTransportadoraUsuario();
  const sitF = document.getElementById("filtroSituacao")?.value || "";
  const buscaF = document.getElementById("filtroBusca").value.trim().toLowerCase();

  const rotasFiltradas = state.rotas.filter(r =>
    (!dataF || r.data_leitura === dataF) &&
    (!cicloF || r.rota.includes(cicloF)) &&
    (!transpF || r.transportadora === transpF) &&
    (!buscaF || (r.rota + " " + r.motorista + " " + r.placa + " " + r.transportadora).toLowerCase().includes(buscaF))
  );
  const pacotesBaseSemSituacao = state.pacotes.filter(p =>
    !isMotivoTransferido(p.motivo) &&
    (!dataF || p.data_ocorrencia === dataF) &&
    (!cicloF || p.rota.includes(cicloF)) &&
    (!transpF || p.transportadora === transpF) &&
    (filtroMotivosMulti.size === 0 || filtroMotivosMulti.has(normalizarMotivo(p.motivo))) &&
    (!buscaF || (p.id_pacote + " " + p.rota + " " + p.motorista + " " + p.placa + " " + p.motivo).toLowerCase().includes(buscaF))
  );
  const pacotesFiltrados = pacotesBaseSemSituacao.filter(p =>
    filtroSituacoesMulti.size > 0 ? filtroSituacoesMulti.has(p.situacao) : (!sitF || p.situacao === sitF)
  );
  return { rotasFiltradas, pacotesFiltrados, pacotesBaseSemSituacao };
}

function calcularMetricasConsolidadas(rotas, pacotes) {
  const totalPacotes = rotas.reduce((acc, r) => acc + (r.total_pacotes || 0), 0);
  const entregues = rotas.reduce((acc, r) => acc + (r.entregues || 0), 0);
  const pendentes = rotas.reduce((acc, r) => acc + (r.pendentes || 0), 0);
  const falhasRotas = rotas.reduce((acc, r) => acc + (r.falhas || 0), 0);

  const revertidos = pacotes.filter(p => p.situacao === "Revertido").length;
  const pendentesPainel = pacotes.filter(p => p.situacao === "Pendente").length;
  const naoRevertidos = pacotes.filter(p => p.situacao === "Não Revertido").length;
  const pacotesAtivos = pacotes.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente");

  const falhasAtivas = Math.max(Math.max(0, falhasRotas - revertidos - pendentesPainel), pacotesAtivos.length);
  const falhasNaoAbsorvidas = Math.max(0, falhasRotas - pacotesAtivos.length - pendentesPainel);
  const revPendentesSync = Math.min(revertidos, falhasNaoAbsorvidas);
  const baseCalc = totalPacotes > 0 ? totalPacotes : (entregues + pendentes + falhasAtivas + revertidos + pendentesPainel);

  const entreguesEfetivos = baseCalc > 0
    ? Math.min(baseCalc, entregues + revPendentesSync)
    : (entregues + revPendentesSync);
  const possiveisEntregues = baseCalc > 0
    ? Math.min(baseCalc, entreguesEfetivos + pendentes)
    : (entreguesEfetivos + pendentes);

  const dsReal = baseCalc > 0 ? ((entreguesEfetivos / baseCalc) * 100) : 0;
  const dsPossivel = baseCalc > 0 ? ((possiveisEntregues / baseCalc) * 100) : 0;

  return {
    totalPacotes,
    baseCalc,
    entregues,
    entreguesEfetivos,
    possiveisEntregues,
    pendentes,
    pendentesPainel,
    falhasAtivas,
    revertidos,
    naoRevertidos,
    dsReal,
    dsPossivel
  };
}

function renderizarTudo() {
  const { rotasFiltradas, pacotesFiltrados, pacotesBaseSemSituacao } = obterDadosFiltrados();
  renderizarKPIs(rotasFiltradas, pacotesFiltrados);
  if (isUsuarioAdmin()) {
    renderizarTabelaTransportadoras(rotasFiltradas, pacotesFiltrados);
  }
  renderizarGridRotas(rotasFiltradas, pacotesFiltrados);
  const tabPacEl = document.getElementById("tabelaPacotes")?.closest(".tab-panel");
  if (tabPacEl) renderizarBannerDivergencias(tabPacEl, obterDivergenciasRotas(rotasFiltradas));
  renderizarResumoAnaliticoPacotes(pacotesBaseSemSituacao);
  renderizarTabelaPacotes(pacotesFiltrados);
  if (isUsuarioAdmin()) {
    renderizarCentralCobrancas(rotasFiltradas, pacotesFiltrados);
    renderizarAprovacoesPendentes();
    renderizarHistorico();
  }
  renderizarPainelAlertas();

  document.querySelectorAll("td").forEach(td => {
    if (td.textContent.trim() === "Motivo não informado") {
      td.innerHTML = '<span class="pill-num pill-warn">Motivo não informado (Verificar)</span>';
    }
  });
}

function renderizarKPIs(rotas, pacotes) {
  state.parametros.META_DS = "98.60";
  const m = calcularMetricasConsolidadas(rotas, pacotes);

  const novasFalhas = pacotes.filter(p => p.situacao === "Nova falha").length;
  const aguardandoRet = pacotes.filter(p => p.situacao === "Aguardando retorno").length;
  const emTratativa = pacotes.filter(p => p.situacao === "Em tratativa").length;
  const revAlinhada = pacotes.filter(p => p.situacao === "Reversão alinhada").length;
  const pendAprov = state.tratativas.filter(t => t.situacao_aprovacao === "Aguardando aprovação").length;
  const badgeAprov = document.getElementById("badgePendentesAprov");
  if (badgeAprov) badgeAprov.innerText = pendAprov;

  const elMeta = document.getElementById("kpiDsMeta");
  if (elMeta) elMeta.innerText = "Meta: 98,60%";

  const elDs = document.getElementById("kpiDsReal");
  elDs.innerText = m.dsReal.toFixed(2).replace(".", ",") + "%";
  const atingiu = m.dsReal >= 98.6;
  elDs.style.color = atingiu ? "#16a34a" : (m.dsReal >= 97.0 ? "#d97706" : "#dc2626");
  const cardDs = elDs.closest(".kpi-card");
  if (cardDs) {
    cardDs.style.borderLeftColor = atingiu ? "#16a34a" : "#dc2626";
    cardDs.style.background = atingiu
      ? "linear-gradient(135deg, #dcfce7 0%, #f0fdf4 100%)"
      : "linear-gradient(135deg, #ffffff 75%, #fef2f2 100%)";
  }

  document.getElementById("kpiDsSub").innerText = m.entreguesEfetivos + " de " + m.baseCalc + " pacotes";
  document.getElementById("barDsReal").style.width = Math.min(100, m.dsReal) + "%";

  const elDsPoss = document.getElementById("kpiDsPossivel");
  elDsPoss.innerText = m.dsPossivel.toFixed(2).replace(".", ",") + "%";
  if (elDsPoss.nextElementSibling) {
    elDsPoss.nextElementSibling.innerText = "Se entregar " + m.pendentes + " pendentes (" + m.possiveisEntregues + "/" + m.baseCalc + ")";
  }

  const qtdAmb = rotas.filter(r => r.is_ambulancia).length;
  const rotasComFalhaAtiva = rotas.filter(r => {
    const pR = pacotes.filter(p => p.rota === r.rota);
    const revR = pR.filter(p => p.situacao === "Revertido").length;
    const pendR = pR.filter(p => p.situacao === "Pendente").length;
    const ativosR = pR.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    return Math.max(Math.max(0, (Number(r.falhas) || 0) - revR - pendR), ativosR) > 0;
  }).length;
  document.getElementById("kpiTotalRotas").innerText = rotas.length;
  document.getElementById("kpiRotasFalhaSub").innerText = rotasComFalhaAtiva + " com falha • " + qtdAmb + " Ambulancia";

  const rotasStem = rotas.filter(r => (r.stem_out_min || 0) > 0);
  const mediaStem = rotasStem.length > 0 ? Math.round(rotasStem.reduce((acc, r) => acc + r.stem_out_min, 0) / rotasStem.length) : 0;
  const finAbaixoMeta = rotas.filter(r => r.situacao_operacional === "Finalizada" && (r.orh_min || 0) > 0 && r.orh_min < META_ORH_MIN).length;
  document.getElementById("kpiStemOutMedio").innerText = formatarMinutosHHMM(mediaStem);
  document.getElementById("kpiOrhMetaSub").innerText = finAbaixoMeta + " de " + rotas.filter(r => r.situacao_operacional === "Finalizada").length + " fin. < 08:40h";

  document.getElementById("kpiEntregues").innerText = m.entreguesEfetivos;
  document.getElementById("kpiPendentes").innerText = m.pendentes;
  document.getElementById("kpiTotalPacotesSub").innerText = "Total: " + m.baseCalc + " pacotes";
  document.getElementById("kpiTotalFalhas").innerText = m.falhasAtivas;
  document.getElementById("kpiNovasFalhasSub").innerText = novasFalhas + " novas • " + m.pendentesPainel + " pendentes";

  const subFalhasEl = document.getElementById("kpiNovasFalhasSub");
  const cardFalhas = subFalhasEl?.closest(".kpi-card") || document.getElementById("kpiTotalFalhas")?.closest(".kpi-card");
  if (cardFalhas) {
    let wrapLimite = document.getElementById("wrapLimiteInsucessos986");
    let badgeLimite = document.getElementById("badgeLimiteInsucessos986");
    if (!wrapLimite) {
      wrapLimite = document.createElement("div");
      wrapLimite.id = "wrapLimiteInsucessos986";
      wrapLimite.style.cssText = "margin-top:6px;";
      badgeLimite = document.createElement("span");
      badgeLimite.id = "badgeLimiteInsucessos986";
      badgeLimite.style.cssText = "display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;line-height:1.3;letter-spacing:0.2px;";
      wrapLimite.appendChild(badgeLimite);
      if (subFalhasEl) subFalhasEl.insertAdjacentElement("afterend", wrapLimite);
      else cardFalhas.appendChild(wrapLimite);
    }
    const maxFalhas986 = m.baseCalc * 0.014;
    const maxFalhasFmt = maxFalhas986.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const dentroLimite = m.baseCalc === 0 || m.falhasAtivas <= maxFalhas986;
    badgeLimite.textContent = "Máx. 98,6%: " + maxFalhasFmt;
    badgeLimite.title = "Limite máximo de insucessos para bater DS 98,60% (" + m.baseCalc + " pacotes × 0,014 = " + maxFalhasFmt + ")";
    badgeLimite.style.background = dentroLimite ? "#dcfce7" : "#fee2e2";
    badgeLimite.style.color = dentroLimite ? "#166534" : "#991b1b";
    badgeLimite.style.border = dentroLimite ? "1px solid #86efac" : "1px solid #fca5a5";
  }

  document.getElementById("kpiEmTratativa").innerText = emTratativa;
  document.getElementById("kpiRevAlinhada").innerText = revAlinhada;
  document.getElementById("kpiAguardandoRetSub").innerText = aguardandoRet + " aguardando retorno";
  document.getElementById("kpiRevertidos").innerText = m.revertidos;
  document.getElementById("kpiNaoRevertidos").innerText = m.naoRevertidos;
  document.getElementById("kpiAguardAprovSub").innerText = pendAprov + " aguardando aprovacao";
}

function garantirControleOrdenacaoTransp() {
  const tabela = document.getElementById("tabelaTransportadoras");
  if (!tabela) return;
  const existente = document.getElementById("barraOrdemTransp");
  if (!isUsuarioAdmin()) {
    if (existente) existente.remove();
    return;
  }
  if (existente) return;

  const card = tabela.closest(".card") || tabela.parentElement;
  const titulo = card ? card.querySelector("h2, h3, .card-title") : null;
  const barra = document.createElement("div");
  barra.id = "barraOrdemTransp";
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
  if (!isUsuarioAdmin()) return;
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
  if (!isUsuarioAdmin()) return;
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
    const seta = sortTransp.campo === campo ? (sortTransp.direcao === "asc" ? " ▲" : " ▼") : "";
    ths[i].style.cursor = "pointer";
    ths[i].onclick = () => ordenarTranspPor(campo);
    ths[i].innerText = label + seta;
  });

  const nomes = new Set([...rotas.map(r => r.transportadora), ...pacotes.map(p => p.transportadora)]);
  const linhas = Array.from(nomes).map(nome => {
    const rT = rotas.filter(r => r.transportadora === nome);
    const pT = pacotes.filter(p => p.transportadora === nome);
    const mT = calcularMetricasConsolidadas(rT, pT);
    const totalOcorrencias = mT.falhasAtivas + mT.revertidos;
    const percFalha = mT.totalPacotes > 0 ? Number(((mT.falhasAtivas / mT.totalPacotes) * 100).toFixed(1)) : 0;
    const percRev = totalOcorrencias > 0 ? Number(((mT.revertidos / totalOcorrencias) * 100).toFixed(1)) : 0;
    const ds = mT.totalPacotes > 0 ? Number(mT.dsReal.toFixed(1)) : -1;

    return {
      nome,
      qtdRotas: rT.length,
      totalPac: mT.totalPacotes,
      ent: mT.entreguesEfetivos,
      pend: mT.pendentes,
      fal: mT.falhasAtivas,
      percFalha,
      rev: mT.revertidos,
      naoRev: mT.naoRevertidos,
      percRev,
      ds
    };
  });

  const mult = sortTransp.direcao === "asc" ? 1 : -1;
  linhas.sort((a, b) => {
    if (sortTransp.campo === "nome") return a.nome.localeCompare(b.nome) * mult;
    return ((a[sortTransp.campo] ?? 0) - (b[sortTransp.campo] ?? 0)) * mult;
  });

  tabela.querySelector("tbody").innerHTML = linhas.map(l => {
    const corDs = l.ds >= 98.6 ? "#16a34a" : (l.ds >= 95.0 ? "#d97706" : "#dc2626");
    const badgePend = l.pend > 0 ? '<span class="pill-num pill-warn">' + l.pend + '</span>' : '<span class="pill-num pill-neutral">0</span>';
    const badgeFal = l.fal > 0 ? '<span class="pill-num pill-bad">' + l.fal + '</span>' : '<span class="pill-num pill-ok">0</span>';
    const badgeRev = l.rev > 0 ? '<span class="pill-num pill-ok">' + l.rev + '</span>' : '<span class="pill-num pill-neutral">0</span>';
    const badgeNaoRev = l.naoRev > 0 ? '<span class="pill-num pill-bad">' + l.naoRev + '</span>' : '<span class="pill-num pill-neutral">0</span>';
    const celDs = l.ds >= 0
      ? '<strong style="color:' + corDs + ';font-size:14px;">' + l.ds.toFixed(1) + '%</strong>' +
        '<div class="ds-bar-wrap"><div class="ds-bar-fill" style="width:' + Math.min(100, l.ds) + '%;background:' + corDs + ';"></div></div>'
      : '-';
    return '<tr><td><strong>' + l.nome + '</strong></td>' +
      '<td>' + l.qtdRotas + '</td><td><strong>' + l.totalPac + '</strong></td>' +
      '<td class="text-green"><strong>' + l.ent + '</strong></td><td>' + badgePend + '</td>' +
      '<td>' + badgeFal + '</td><td>' + l.percFalha.toFixed(1) + '%</td>' +
      '<td>' + badgeRev + '</td><td>' + badgeNaoRev + '</td>' +
      '<td>' + l.percRev.toFixed(1) + '%</td><td>' + celDs + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="focarTransportadora(\'' + l.nome + '\')">Focar</button></td></tr>';
  }).join("") || '<tr><td colspan="12" class="text-muted">Nenhum dado.</td></tr>';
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

function calcularMetaOrh840(r) {
  const ent = Number(r.entregues) || 0;
  const pend = Number(r.pendentes) || 0;
  const fal = Number(r.falhas) || 0;
  const total = Number(r.total_pacotes) || (ent + pend + fal);
  const orh = Number(r.orh_min) || 0;
  const ozh = Number(r.ozh_min) || 0;
  const stem = Number(r.stem_out_min) || 0;
  const tempoDecorrido = orh > 0 ? orh : (ozh + stem);
  const finalizada = String(r.situacao_operacional || "").toLowerCase() === "finalizada" || (total > 0 && pend === 0 && (ent + fal) > 0);
  const restantes = (ent === 0 && pend === 0 && fal === 0 && total > 0) ? total : pend;

  if (finalizada || (total > 0 && restantes === 0)) {
    const dentro = tempoDecorrido <= META_ORH_MIN;
    return {
      status: dentro ? "concluida_ok" : "concluida_fora",
      valor: null,
      texto: dentro ? "No prazo" : "Acima 08:40",
      sub: tempoDecorrido > 0 ? formatarMinutosHHMM(tempoDecorrido) : "Finalizada",
      cor: dentro ? "#16a34a" : "#dc2626"
    };
  }

  if (restantes <= 0) {
    return { status: "sem_dados", valor: null, texto: "-", sub: "", cor: "#64748b" };
  }

  const minRestantes = META_ORH_MIN - tempoDecorrido;
  if (minRestantes <= 0) {
    return {
      status: "estourado",
      valor: Infinity,
      texto: "ORH > 08:40",
      sub: restantes + " pend.",
      cor: "#dc2626"
    };
  }

  const metaHora = restantes / (minRestantes / 60);
  const pacHAtual = calcularPacotesPorHora(r);
  let cor = "#1d4ed8";
  if (pacHAtual !== null) {
    cor = pacHAtual >= metaHora ? "#16a34a" : (metaHora >= 8.0 ? "#dc2626" : "#d97706");
  } else if (metaHora >= 8.0) {
    cor = "#dc2626";
  }

  return {
    status: "ativa",
    valor: metaHora,
    texto: metaHora.toFixed(1).replace(".", ",") + "/h",
    sub: restantes + "p / " + formatarMinutosHHMM(minRestantes),
    cor
  };
}

function contarPacotesDaRota(r, pacsDia, rotasSet) {
  const diretos = pacsDia.filter(p => p.rota === r.rota);
  if (!(r.is_ambulancia || String(r.rota || "").startsWith("AMB_"))) {
    return diretos;
  }
  const placaR = String(r.placa || "").trim().toUpperCase();
  const motR = String(r.motorista || "").trim().toLowerCase();
  const vinculadosAmb = pacsDia.filter(p => {
    if (p.rota === r.rota || rotasSet.has(p.rota)) return false;
    const placaP = String(p.placa || "").trim().toUpperCase();
    const motP = String(p.motorista || "").trim().toLowerCase();
    return (placaR && placaP && placaR === placaP) || (motR && motP && motR === motP);
  });
  if (vinculadosAmb.length === 0) return diretos;
  const mapa = new Map();
  diretos.forEach(p => mapa.set(p.id_pacote, p));
  vinculadosAmb.forEach(p => mapa.set(p.id_pacote, p));
  return Array.from(mapa.values());
}

function obterDivergenciasRotas(rotas) {
  if (!isUsuarioAdmin()) return [];
  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt && !isMotivoTransferido(p.motivo));
  const rotasDiaSet = new Set(state.rotas.filter(x => x.data_leitura === dt).map(x => x.rota));
  const rotasSet = rotasDiaSet.size > 0 ? rotasDiaSet : new Set((rotas || []).map(r => r.rota));
  const divergencias = [];

  (rotas || []).forEach(r => {
    const pacsRota = contarPacotesDaRota(r, pacsDia, rotasSet);
    const revRota = pacsRota.filter(p => p.situacao === "Revertido").length;
    const pendRota = pacsRota.filter(p => p.situacao === "Pendente").length;
    const ativosRota = pacsRota.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    const falhasRotaAbertas = Math.max(0, (Number(r.falhas) || 0) - revRota - pendRota);
    const faltantes = falhasRotaAbertas - ativosRota;

    if (faltantes > 0) {
      divergencias.push({
        rota: r.rota,
        transportadora: r.transportadora,
        motorista: r.motorista || "-",
        placa: r.placa || "-",
        falhasRota: falhasRotaAbertas,
        lidosPainel: ativosRota,
        faltantes,
        semNenhumId: ativosRota === 0
      });
    }
  });

  divergencias.sort((a, b) =>
    ((b.semNenhumId ? 1 : 0) - (a.semNenhumId ? 1 : 0)) ||
    (b.faltantes - a.faltantes) ||
    String(a.rota || "").localeCompare(String(b.rota || ""), "pt-BR")
  );
  return divergencias;
}

function renderizarBannerDivergencias(containerPai, divergencias) {
  if (!containerPai) return;
  let box = containerPai.querySelector(".alerta-divergencia-ids");
  if (!isUsuarioAdmin() || !divergencias || divergencias.length === 0) {
    if (box) box.remove();
    return;
  }
  const qtdSemNenhum = divergencias.filter(d => d.semNenhumId).length;
  const critico = qtdSemNenhum > 0;
  if (!box) {
    box = document.createElement("div");
    box.className = "alerta-divergencia-ids";
    containerPai.insertBefore(box, containerPai.firstChild);
  }
  box.style.cssText = critico
    ? "background:#fef2f2;border:1px solid #f87171;border-left:5px solid #dc2626;border-radius:8px;padding:12px 14px;margin-bottom:14px;color:#7f1d1d;"
    : "background:#fffbeb;border:1px solid #f59e0b;border-left:5px solid #d97706;border-radius:8px;padding:12px 14px;margin-bottom:14px;color:#78350f;";

  const totalFaltantes = divergencias.reduce((acc, d) => acc + d.faltantes, 0);
  const iconeTopo = critico ? String.fromCodePoint(0x1F6A8) : String.fromCodePoint(0x26A0, 0xFE0F);
  const corLinhaDiv = critico ? "#fca5a5" : "#fcd34d";

  const itensHtml = divergencias.map(d => {
    const rotaEsc = String(d.rota || "").replace(/'/g, "\\'");
    const txtFal = d.falhasRota === 1 ? "1 falha na rota" : (d.falhasRota + " falhas na rota");
    const txtId = d.lidosPainel === 1 ? "1 ID lido" : (d.lidosPainel + " IDs lidos");
    const txtFalta = d.faltantes === 1 ? "falta 1" : ("faltam " + d.faltantes);
    const tagZero = d.semNenhumId
      ? '<span style="display:inline-block;background:#dc2626;color:#fff;font-size:10px;font-weight:800;padding:2px 6px;border-radius:4px;margin-right:6px;">SEM ID LIDO</span>'
      : '';
    const corDet = d.semNenhumId ? "#b91c1c" : "#b45309";
    const clsBtn = d.semNenhumId ? "btn btn-red btn-sm" : "btn btn-yellow btn-sm";
    return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px dashed ' + corLinhaDiv + ';">' +
      '<div>' + tagZero + '<strong>' + escaparHtml(d.rota) + '</strong> \u2022 ' + escaparHtml(d.transportadora) +
      ' \u2022 Motorista: <strong>' + escaparHtml(d.motorista) + '</strong> (' + escaparHtml(d.placa) + ')' +
      ' \u2014 <span style="color:' + corDet + ';font-weight:700;">' + txtFal + ' vs. ' + txtId + ' (' + txtFalta + ')</span></div>' +
      '<button type="button" class="' + clsBtn + '" onclick="abrirModalIncluirPacote(\'' + rotaEsc + '\')">+ Incluir ID faltante</button>' +
    '</div>';
  }).join("");

  const extraZero = critico ? (' \u2014 ' + qtdSemNenhum + ' rota(s) sem nenhum ID capturado!') : '';
  box.innerHTML =
    '<div style="font-weight:700;margin-bottom:6px;">' + iconeTopo + ' Diverg\u00eancia de IDs: ' + divergencias.length + ' rota(s) com ' + totalFaltantes + ' pacote(s) n\u00e3o capturado(s)' + extraZero + '</div>' +
    itensHtml;
}


function garantirControleOrdenacaoRotas() {
  const tabela = document.getElementById("tabelaRotas");
  if (!tabela || !tabela.parentElement) return;
  let barra = document.getElementById("barraOrdemRotas");
  if (!barra) {
    barra = document.createElement("div");
    barra.id = "barraOrdemRotas";
    barra.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0 12px;";
    barra.innerHTML =
      '<label for="selectOrdemRotas" style="font-size:12px;font-weight:700;color:#475569;">ORDENAR ROTAS:</label>' +
      '<select id="selectOrdemRotas" style="padding:6px 10px;border-radius:6px;border:1px solid #cbd5e1;font-size:13px;background:#fff;">' +
        '<option value="fal_desc">Falhas: Maior -> Menor (Padr\u00e3o)</option>' +
        '<option value="fal_asc">Falhas: Menor -> Maior</option>' +
        '<option value="rota_asc">Rota: A -> Z</option>' +
        '<option value="rota_desc">Rota: Z -> A</option>' +
        '<option value="motorista_asc">Motorista: A -> Z</option>' +
        '<option value="motorista_desc">Motorista: Z -> A</option>' +
        '<option value="transportadora_asc">Transportadora: A -> Z</option>' +
        '<option value="transportadora_desc">Transportadora: Z -> A</option>' +
        '<option value="ds_asc">DS Rota: Menor -> Maior</option>' +
        '<option value="ds_desc">DS Rota: Maior -> Menor</option>' +
        '<option value="pend_desc">Pendentes: Maior -> Menor</option>' +
        '<option value="ent_desc">Entregues: Maior -> Menor</option>' +
        '<option value="pach_asc">PAC/H: Menor -> Maior</option>' +
        '<option value="pach_desc">PAC/H: Maior -> Menor</option>' +
        '<option value="orh_desc">ORH: Maior -> Menor</option>' +
        '<option value="meta_desc">Meta 08:40: Mais cr\u00edtica</option>' +
        '<option value="sit_asc">Situa\u00e7\u00e3o: A -> Z</option>' +
      '</select>' +
      '<span style="font-size:11px;color:#64748b;">(Ou clique no t\u00edtulo de qualquer coluna)</span>';
    tabela.parentElement.insertBefore(barra, tabela);

    document.getElementById("selectOrdemRotas").addEventListener("change", (e) => {
      const partes = e.target.value.split("_");
      sortRotas = { campo: partes[0], direcao: partes[1] };
      renderizarTudo();
    });
  }
  const sel = document.getElementById("selectOrdemRotas");
  const opc = sortRotas.campo + "_" + sortRotas.direcao;
  if (sel && Array.from(sel.options).some(o => o.value === opc)) {
    sel.value = opc;
  }
}

window.ordenarRotasPor = (campo) => {
  if (sortRotas.campo === campo) {
    sortRotas.direcao = sortRotas.direcao === "asc" ? "desc" : "asc";
  } else {
    const camposAsc = ["rota", "transportadora", "motorista", "placa", "ds", "pach", "sit"];
    sortRotas = { campo, direcao: camposAsc.includes(campo) ? "asc" : "desc" };
  }
  renderizarTudo();
};

function renderizarGridRotas(rotas, pacotes) {
  const isAdmin = isUsuarioAdmin();
  const tabela = document.getElementById("tabelaRotas");
  if (!tabela) return;
  garantirControleOrdenacaoRotas();

  const tbody = tabela.querySelector("tbody");
  const trHead = tabela.querySelector("thead tr");
  if (trHead && !trHead.querySelector(".th-pach")) {
    const thPacH = document.createElement("th");
    thPacH.className = "th-pach";
    thPacH.textContent = "PAC/H";

    const thMetaOrh = document.createElement("th");
    thMetaOrh.className = "th-meta-orh";
    thMetaOrh.textContent = "META 08:40";
    thMetaOrh.title = "Ritmo necess\u00e1rio para finalizar os pacotes pendentes dentro do ORH de 08:40h";

    const thDs = Array.from(trHead.children).find(x => /DS\s*ROTA/i.test(x.textContent || ""));
    if (thDs) {
      trHead.insertBefore(thPacH, thDs);
      trHead.insertBefore(thMetaOrh, thDs);
    } else {
      trHead.appendChild(thPacH);
      trHead.appendChild(thMetaOrh);
    }
  }

  if (trHead) {
    Array.from(trHead.children).forEach(th => {
      if (!th.dataset.baseLabel) th.dataset.baseLabel = th.textContent.trim();
      const base = th.dataset.baseLabel;
      let campo = "";
      if (/^ROTA$/i.test(base)) campo = "rota";
      else if (/TRANSPORTADORA/i.test(base)) campo = "transportadora";
      else if (/MOTORISTA/i.test(base)) campo = "motorista";
      else if (/PLACA/i.test(base)) campo = "placa";
      else if (/ENTREGUES/i.test(base)) campo = "ent";
      else if (/PENDENTES/i.test(base)) campo = "pend";
      else if (/FALHAS/i.test(base)) campo = "fal";
      else if (/META.*08:40/i.test(base)) campo = "meta";
      else if (/OZH|ORH|STEM|TEMPO/i.test(base)) campo = "orh";
      else if (/PAC\/H/i.test(base)) campo = "pach";
      else if (/DS\s*ROTA/i.test(base)) campo = "ds";
      else if (/SITUA/i.test(base)) campo = "sit";

      if (campo) {
        th.style.cursor = "pointer";
        th.onclick = () => window.ordenarRotasPor(campo);
        const seta = sortRotas.campo === campo ? (sortRotas.direcao === "asc" ? " \u25B2" : " \u25BC") : "";
        th.innerText = base + seta;
      }
    });
  }

  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt && !isMotivoTransferido(p.motivo));
  let lista = [...rotas];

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
      if (p.situacao !== "Revertido" && p.situacao !== "Pendente") mapR.get(p.rota).falhas++;
    });
    lista = Array.from(mapR.values());
  }

  const rotasDiaSet = new Set(state.rotas.filter(x => x.data_leitura === dt).map(x => x.rota));
  const rotasSet = rotasDiaSet.size > 0 ? rotasDiaSet : new Set(lista.map(r => r.rota));
  const divergencias = obterDivergenciasRotas(lista);
  if (tabela.parentElement) {
    renderizarBannerDivergencias(tabela.parentElement, divergencias);
  }

  const itensCalculados = lista.map(r => {
    const pacsDiaRota = contarPacotesDaRota(r, pacsDia, rotasSet);
    const idsRota = new Set(pacsDiaRota.map(p => p.id_pacote));
    const pacs = pacotes.filter(p => p.rota === r.rota || idsRota.has(p.id_pacote));

    const revDiaRota = pacsDiaRota.filter(p => p.situacao === "Revertido").length;
    const pendDiaRota = pacsDiaRota.filter(p => p.situacao === "Pendente").length;
    const ativosDiaRota = pacsDiaRota.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    const ativosExibidos = pacs.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    const falhasRotaAbertas = Math.max(0, (Number(r.falhas) || 0) - revDiaRota - pendDiaRota);
    const falhasExibidas = Math.max(falhasRotaAbertas, ativosExibidos);
    const faltantes = falhasRotaAbertas - ativosDiaRota;

    const metaOrh = calcularMetaOrh840(r);
    const pacH = calcularPacotesPorHora(r);
    const totalR = Number(r.total_pacotes) || 0;
    const entR = Number(r.entregues) || 0;
    const falhasNaoAbsorvidasR = Math.max(0, (Number(r.falhas) || 0) - ativosDiaRota - pendDiaRota);
    const revPendSyncR = Math.min(revDiaRota, falhasNaoAbsorvidasR);
    const entEfetR = totalR > 0 ? Math.min(totalR, entR + revPendSyncR) : (entR + revPendSyncR);
    const dsRotaVal = totalR > 0 ? Number(((entEfetR / totalR) * 100).toFixed(2)) : (Number(r.ds_rota) || 0);
    const metaSortVal = metaOrh.status === "estourado" ? 999999 : ((metaOrh.status === "ativa" && metaOrh.valor) ? metaOrh.valor : -1);

    return { r, pacs, ativosDiaRota, falhasExibidas, faltantes, metaOrh, metaSortVal, pacH, totalR, entEfetR, dsRotaVal };
  });

  const mult = sortRotas.direcao === "asc" ? 1 : -1;
  itensCalculados.sort((a, b) => {
    const c = sortRotas.campo;
    if (c === "rota") return String(a.r.rota || "").localeCompare(String(b.r.rota || ""), "pt-BR") * mult;
    if (c === "transportadora") return String(a.r.transportadora || "").localeCompare(String(b.r.transportadora || ""), "pt-BR") * mult;
    if (c === "motorista") return String(a.r.motorista || "").localeCompare(String(b.r.motorista || ""), "pt-BR") * mult;
    if (c === "placa") return String(a.r.placa || "").localeCompare(String(b.r.placa || ""), "pt-BR") * mult;
    if (c === "sit") return String(a.r.situacao_operacional || "").localeCompare(String(b.r.situacao_operacional || ""), "pt-BR") * mult;
    if (c === "ent") return (a.entEfetR - b.entEfetR) * mult;
    if (c === "pend") return ((Number(a.r.pendentes) || 0) - (Number(b.r.pendentes) || 0)) * mult;
    if (c === "orh") return ((Number(a.r.orh_min) || 0) - (Number(b.r.orh_min) || 0)) * mult;
    if (c === "pach") return ((a.pacH !== null ? a.pacH : -1) - (b.pacH !== null ? b.pacH : -1)) * mult;
    if (c === "meta") return (a.metaSortVal - b.metaSortVal) * mult;
    if (c === "ds") {
      const dsA = (a.totalR > 0 || a.r.ds_rota) ? a.dsRotaVal : -1;
      const dsB = (b.totalR > 0 || b.r.ds_rota) ? b.dsRotaVal : -1;
      return (dsA - dsB) * mult;
    }
    const diffFal = (a.falhasExibidas - b.falhasExibidas) * mult;
    if (diffFal !== 0) return diffFal;
    return ((Number(b.r.pendentes) || 0) - (Number(a.r.pendentes) || 0)) || String(a.r.rota || "").localeCompare(String(b.r.rota || ""), "pt-BR");
  });

  tbody.innerHTML = itensCalculados.map((item, idx) => {
    const { r, pacs, ativosDiaRota, falhasExibidas, faltantes, metaOrh, pacH, totalR, entEfetR, dsRotaVal } = item;
    const rotaEsc = String(r.rota || "").replace(/'/g, "\\'");
    const transpEsc = String(r.transportadora || "").replace(/'/g, "\\'");

    let badgeDiv = "";
    if (isAdmin && faltantes > 0) {
      if (ativosDiaRota === 0) {
        badgeDiv = ' <span style="display:inline-block;background:#fee2e2;color:#991b1b;border:1px solid #f87171;font-size:10px;padding:1px 5px;border-radius:4px;font-weight:800;" title="Nenhum ID capturado para esta rota! Inclua manualmente.">SEM ID (-' + faltantes + ')</span>';
      } else {
        badgeDiv = ' <span style="display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;font-size:10px;padding:1px 5px;border-radius:4px;font-weight:700;" title="Faltam ' + faltantes + ' ID(s) nesta rota">-' + faltantes + ' ID</span>';
      }
    }

    const pacHTxt = pacH !== null ? pacH.toFixed(1).replace(".", ",") + "/h" : "-";
    const limiarPacH = (metaOrh.status === "ativa" && metaOrh.valor) ? metaOrh.valor : META_PAC_HORA;
    const pacHCor = pacH === null ? "#64748b" : (pacH >= limiarPacH ? "#16a34a" : "#dc2626");

    const metaOrhHtml = '<strong style="color:' + metaOrh.cor + ';">' + metaOrh.texto + '</strong>' +
      (metaOrh.sub ? '<br><small class="text-muted" style="font-size:10px;">' + metaOrh.sub + '</small>' : '');

    const orhOk = r.situacao_operacional === "Finalizada" && r.orh_min > 0 && r.orh_min < META_ORH_MIN;
    const tempos = (r.ozh_min || r.orh_min)
      ? '<small>OZH: <b>' + formatarMinutosHHMM(r.ozh_min) + '</b> | ORH: <b class="' +
        (orhOk ? 'text-green' : '') + '">' + formatarMinutosHHMM(r.orh_min) +
        '</b><br>Stem: <span class="text-amber">' + formatarMinutosHHMM(r.stem_out_min) + '</span></small>'
      : "-";
    const amb = r.is_ambulancia
      ? '<br><span class="status-pill st-aguardando" style="font-size:10px;">AMBULANCIA</span>' : '';

    const pacsCobraveis = pacs.filter(p => !["Revertido", "N\u00e3o Revertido", "Pendente"].includes(p.situacao));
    let cob = "-";
    if (isAdmin && pacsCobraveis.length > 0) {
      const rotaCobEsc = String(pacsCobraveis[0].rota || "").replace(/'/g, "\\'");
      cob = '<button class="btn btn-yellow btn-sm" onclick="abrirModalCobrancaRota(\'' + rotaCobEsc + '\', \'' + transpEsc + '\')">Cobrar</button>';
    } else if (isAdmin && faltantes > 0) {
      cob = '<button class="btn btn-red btn-sm" onclick="abrirModalIncluirPacote(\'' + rotaEsc + '\')">+ ID</button>';
    }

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
    const classeExp = rotasExpandidas.has(r.rota) ? "expand-row" : "expand-row hidden";
    return '<tr style="cursor:pointer;" onclick="toggleDetalhesRota(\'det_' + idx + '\', \'' + rotaEsc + '\')">' +
      '<td><strong>' + r.rota + '</strong>' + amb + '</td><td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '</td><td>' + (r.placa || "-") + '</td>' +
      '<td class="text-green">' + entEfetR + '</td><td>' + r.pendentes + '</td>' +
      '<td class="' + (falhasExibidas > 0 ? 'text-red' : '') + '">' +
      '<strong>' + falhasExibidas + '</strong>' + badgeDiv + '</td><td>' + tempos + '</td>' +
      '<td class="td-pach"><strong style="color:' + pacHCor + ';">' + pacHTxt + '</strong></td>' +
      '<td class="td-meta-orh">' + metaOrhHtml + '</td>' +
      '<td>' + (totalR > 0 || r.ds_rota ? dsRotaVal + "%" : "-") + '</td><td>' + r.situacao_operacional + '</td>' +
      '<td onclick="event.stopPropagation()">' + cob + '</td></tr>' +
      '<tr id="det_' + idx + '" class="' + classeExp + '"><td colspan="13">' +
      '<strong>Pacotes na rota ' + r.rota + ':</strong>' + sub + '</td></tr>';
  }).join("") || '<tr><td colspan="13" class="text-muted">Nenhuma rota.</td></tr>';
}


function escaparHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function obterObservacaoNaoRevertidoPacote(p) {
  const tratNaoRev = state.tratativas.find(t =>
    t.id_pacote === p.id_pacote &&
    (t.situacao_solicitada === "Não Revertido" || t.situacao_solicitada === "N\u00e3o Revertido") &&
    t.observacoes_detalhadas
  ) || state.tratativas.find(t => t.id_pacote === p.id_pacote && t.observacoes_detalhadas);

  const histNaoRev = state.historico.find(h =>
    h.id_pacote === p.id_pacote && h.observacoes && h.observacoes !== "-"
  );

  const obs = (tratNaoRev?.observacoes_detalhadas || histNaoRev?.observacoes || "Sem observação registrada").trim();
  return obs || "Sem observação registrada";
}

function desenharRetanguloArredondado(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  }
  ctx.closePath();
}

function quebrarTextoCanvas(ctx, texto, maxWidth) {
  const palavras = String(texto || "").split(/\s+/);
  const linhas = [];
  let atual = "";
  for (const p of palavras) {
    const teste = atual ? (atual + " " + p) : p;
    if (ctx.measureText(teste).width <= maxWidth) {
      atual = teste;
    } else {
      if (atual) linhas.push(atual);
      if (ctx.measureText(p).width > maxWidth) {
        let pedaco = "";
        for (const ch of p) {
          if (ctx.measureText(pedaco + ch).width <= maxWidth) pedaco += ch;
          else { linhas.push(pedaco); pedaco = ch; }
        }
        atual = pedaco;
      } else {
        atual = p;
      }
    }
  }
  if (atual) linhas.push(atual);
  return linhas.length ? linhas : [""];
}

function desenharPillCanvas(ctx, texto, x, y, bg, fg) {
  ctx.font = "700 12px system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
  const padX = 10;
  const h = 24;
  const w = Math.ceil(ctx.measureText(texto).width + padX * 2);
  desenharRetanguloArredondado(ctx, x, y, w, h, 12);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(texto, x + w / 2, y + h / 2 + 0.5);
  return w;
}

function gerarCanvasResumoAnalitico(resumo) {
  const fontFam = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
  const measureCanvas = document.createElement("canvas");
  const mCtx = measureCanvas.getContext("2d");

  const pad = 26;
  const gap = 22;
  const leftW = 650;
  const rightW = 716;
  const totalW = pad + leftW + gap + rightW + pad;
  const headerH = 74;
  const cardHeadH = 38;
  const colHeadH = 32;
  const footerH = 40;

  const leftRowH = 38;
  const qtdLinhasLeft = Math.max(1, resumo.listaMotivos.length);
  const leftCardH = cardHeadH + colHeadH + qtdLinhasLeft * leftRowH + (resumo.listaMotivos.length > 0 ? footerH : 0);

  const rightObsMaxW = 530;
  const obsLayout = resumo.listaObs.map(o => {
    mCtx.font = "600 13px " + fontFam;
    const linhasTxt = quebrarTextoCanvas(mCtx, o.texto, rightObsMaxW);
    mCtx.font = "400 11px " + fontFam;
    const linhasMeta = o.metaTags ? quebrarTextoCanvas(mCtx, o.metaTags, rightObsMaxW) : [];
    const h = Math.max(46, 11 + linhasTxt.length * 18 + (linhasMeta.length ? (3 + linhasMeta.length * 15) : 0) + 11);
    return { ...o, linhasTxt, linhasMeta, h };
  });

  const bodyRightH = obsLayout.length > 0
    ? obsLayout.reduce((acc, r) => acc + r.h, 0) + footerH
    : 46;
  const rightCardH = cardHeadH + colHeadH + bodyRightH;

  const totalH = headerH + Math.max(leftCardH, rightCardH) + pad;
  const scale = 2;

  const canvas = document.createElement("canvas");
  canvas.width = totalW * scale;
  canvas.height = totalH * scale;

  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, totalW, totalH);

  ctx.fillStyle = "#2563eb";
  ctx.fillRect(0, 0, totalW, 5);

  ctx.font = "800 18px " + fontFam;
  ctx.fillStyle = "#0f172a";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const titulo = "RESUMO ANALÍTICO DE INSUCESSOS & JUSTIFICATIVAS";
  ctx.fillText(titulo, pad, 38);

  let pillX = pad + ctx.measureText(titulo).width + 16;
  pillX += desenharPillCanvas(ctx, "Total: " + resumo.totalGeral, pillX, 26, "#dbeafe", "#1e40af") + 8;
  pillX += desenharPillCanvas(ctx, "Revertidos: " + resumo.totRev, pillX, 26, "#dcfce7", "#166534") + 8;
  desenharPillCanvas(ctx, "Não Rev.: " + resumo.totNaoRev, pillX, 26, "#fee2e2", "#991b1b");

  const dataF = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const dataBR = dataF.split("-").reverse().join("/");
  const transpAtual = isUsuarioAdmin()
    ? (document.getElementById("filtroTransportadora")?.value || "Todas as transportadoras")
    : obterTransportadoraUsuario();
  const cicloAtual = document.getElementById("filtroCiclo")?.value || "Todos os ciclos";
  const horaAtual = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  ctx.font = "600 12px " + fontFam;
  ctx.fillStyle = "#475569";
  ctx.textAlign = "right";
  ctx.fillText(dataBR + " • " + transpAtual + " • " + cicloAtual + " (" + horaAtual + ")", totalW - pad, 38);

  const topY = headerH;

  // QUADRO ESQUERDO
  const lx = pad;
  desenharRetanguloArredondado(ctx, lx, topY, leftW, leftCardH, 8);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(lx + 1, topY + 1, leftW - 2, cardHeadH - 1);
  ctx.beginPath();
  ctx.moveTo(lx, topY + cardHeadH);
  ctx.lineTo(lx + leftW, topY + cardHeadH);
  ctx.strokeStyle = "#e2e8f0";
  ctx.stroke();

  ctx.font = "700 12px " + fontFam;
  ctx.fillStyle = "#334155";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("1. OCORRÊNCIAS POR MOTIVO (TOTAL vs. REVERSÃO)", lx + 14, topY + cardHeadH / 2);

  const lColY = topY + cardHeadH;
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(lx + 1, lColY, leftW - 2, colHeadH);
  ctx.beginPath();
  ctx.moveTo(lx, lColY + colHeadH);
  ctx.lineTo(lx + leftW, lColY + colHeadH);
  ctx.strokeStyle = "#e2e8f0";
  ctx.stroke();

  ctx.font = "700 11px " + fontFam;
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "left";
  ctx.fillText("MOTIVO", lx + 14, lColY + colHeadH / 2);
  ctx.textAlign = "center";
  ctx.fillText("TOTAL", lx + 315, lColY + colHeadH / 2);
  ctx.textAlign = "right";
  ctx.fillText("%", lx + 405, lColY + colHeadH / 2);
  ctx.textAlign = "center";
  ctx.fillText("REV.", lx + 470, lColY + colHeadH / 2);
  ctx.fillText("NÃO REV.", lx + 545, lColY + colHeadH / 2);
  ctx.fillText("ABERTOS", lx + 615, lColY + colHeadH / 2);

  let curLY = lColY + colHeadH;
  if (resumo.listaMotivos.length === 0) {
    ctx.font = "400 12px " + fontFam;
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "left";
    ctx.fillText("Nenhum insucesso registrado neste filtro.", lx + 14, curLY + leftRowH / 2);
    curLY += leftRowH;
  } else {
    resumo.listaMotivos.forEach((m, i) => {
      if (i % 2 === 1) {
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(lx + 1, curLY, leftW - 2, leftRowH);
      }
      ctx.beginPath();
      ctx.moveTo(lx, curLY + leftRowH);
      ctx.lineTo(lx + leftW, curLY + leftRowH);
      ctx.strokeStyle = "#f1f5f9";
      ctx.stroke();

      const midY = curLY + leftRowH / 2;
      const perc = resumo.totalGeral > 0 ? ((m.total / resumo.totalGeral) * 100).toFixed(2).replace(".", ",") + "%" : "0,00%";

      ctx.font = "700 13px " + fontFam;
      ctx.fillStyle = "#1e293b";
      ctx.textAlign = "left";
      ctx.fillText(m.motivo, lx + 14, midY);

      ctx.textAlign = "center";
      ctx.fillText(String(m.total), lx + 315, midY);

      ctx.font = "400 13px " + fontFam;
      ctx.fillStyle = "#475569";
      ctx.textAlign = "right";
      ctx.fillText(perc, lx + 405, midY);

      ctx.font = "700 13px " + fontFam;
      ctx.fillStyle = m.rev > 0 ? "#16a34a" : "#94a3b8";
      ctx.textAlign = "center";
      ctx.fillText(String(m.rev), lx + 470, midY);

      ctx.fillStyle = m.naoRev > 0 ? "#dc2626" : "#94a3b8";
      ctx.fillText(String(m.naoRev), lx + 545, midY);

      ctx.font = "400 13px " + fontFam;
      ctx.fillStyle = "#475569";
      ctx.fillText(String(m.abertos), lx + 615, midY);

      curLY += leftRowH;
    });

    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(lx + 1, curLY, leftW - 2, footerH - 1);
    ctx.beginPath();
    ctx.moveTo(lx, curLY);
    ctx.lineTo(lx + leftW, curLY);
    ctx.strokeStyle = "#cbd5e1";
    ctx.stroke();

    const fMidY = curLY + footerH / 2;
    ctx.font = "800 13px " + fontFam;
    ctx.fillStyle = "#0f172a";
    ctx.textAlign = "left";
    ctx.fillText("Total Geral", lx + 14, fMidY);
    ctx.textAlign = "center";
    ctx.fillText(String(resumo.totalGeral), lx + 315, fMidY);
    ctx.textAlign = "right";
    ctx.fillText("100,00%", lx + 405, fMidY);
    ctx.fillStyle = "#16a34a";
    ctx.textAlign = "center";
    ctx.fillText(String(resumo.totRev), lx + 470, fMidY);
    ctx.fillStyle = "#dc2626";
    ctx.fillText(String(resumo.totNaoRev), lx + 545, fMidY);
    ctx.fillStyle = "#0f172a";
    ctx.fillText(String(resumo.totAbertos), lx + 615, fMidY);
  }

  // QUADRO DIREITO
  const rx = pad + leftW + gap;
  desenharRetanguloArredondado(ctx, rx, topY, rightW, rightCardH, 8);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#fef2f2";
  ctx.fillRect(rx + 1, topY + 1, rightW - 2, cardHeadH - 1);
  ctx.beginPath();
  ctx.moveTo(rx, topY + cardHeadH);
  ctx.lineTo(rx + rightW, topY + cardHeadH);
  ctx.strokeStyle = "#fecaca";
  ctx.stroke();

  ctx.font = "700 12px " + fontFam;
  ctx.fillStyle = "#991b1b";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("2. OBSERVAÇÕES DOS NÃO REVERTIDOS (" + resumo.totalNaoRevObs + ")", rx + 14, topY + cardHeadH / 2);

  const rColY = topY + cardHeadH;
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(rx + 1, rColY, rightW - 2, colHeadH);
  ctx.beginPath();
  ctx.moveTo(rx, rColY + colHeadH);
  ctx.lineTo(rx + rightW, rColY + colHeadH);
  ctx.strokeStyle = "#e2e8f0";
  ctx.stroke();

  ctx.font = "700 11px " + fontFam;
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "left";
  ctx.fillText("OBSERVAÇÃO / JUSTIFICATIVA", rx + 14, rColY + colHeadH / 2);
  ctx.textAlign = "center";
  ctx.fillText("QTD.", rx + 585, rColY + colHeadH / 2);
  ctx.textAlign = "right";
  ctx.fillText("%", rx + rightW - 16, rColY + colHeadH / 2);

  let curRY = rColY + colHeadH;
  if (obsLayout.length === 0) {
    ctx.font = "400 12px " + fontFam;
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "left";
    ctx.fillText("Nenhum pacote Não Revertido neste filtro.", rx + 14, curRY + 23);
    curRY += 46;
  } else {
    obsLayout.forEach((o, i) => {
      if (i % 2 === 1) {
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(rx + 1, curRY, rightW - 2, o.h);
      }
      ctx.beginPath();
      ctx.moveTo(rx, curRY + o.h);
      ctx.lineTo(rx + rightW, curRY + o.h);
      ctx.strokeStyle = "#f1f5f9";
      ctx.stroke();

      let textY = curRY + 18;
      ctx.font = "600 13px " + fontFam;
      ctx.fillStyle = "#1e293b";
      ctx.textAlign = "left";
      o.linhasTxt.forEach(ln => {
        ctx.fillText(ln, rx + 14, textY);
        textY += 18;
      });

      if (o.linhasMeta.length > 0) {
        textY += 2;
        ctx.font = "400 11px " + fontFam;
        ctx.fillStyle = "#64748b";
        o.linhasMeta.forEach(ln => {
          ctx.fillText(ln, rx + 14, textY);
          textY += 15;
        });
      }

      const midY = curRY + o.h / 2;
      const perc = resumo.totalNaoRevObs > 0 ? ((o.qtd / resumo.totalNaoRevObs) * 100).toFixed(1).replace(".", ",") + "%" : "0,0%";

      ctx.font = "700 13px " + fontFam;
      ctx.fillStyle = "#dc2626";
      ctx.textAlign = "center";
      ctx.fillText(String(o.qtd), rx + 585, midY);

      ctx.font = "600 13px " + fontFam;
      ctx.fillStyle = "#475569";
      ctx.textAlign = "right";
      ctx.fillText(perc, rx + rightW - 16, midY);

      curRY += o.h;
    });

    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(rx + 1, curRY, rightW - 2, footerH - 1);
    ctx.beginPath();
    ctx.moveTo(rx, curRY);
    ctx.lineTo(rx + rightW, curRY);
    ctx.strokeStyle = "#cbd5e1";
    ctx.stroke();

    const fMidY = curRY + footerH / 2;
    ctx.font = "800 13px " + fontFam;
    ctx.fillStyle = "#0f172a";
    ctx.textAlign = "left";
    ctx.fillText("Total Não Revertidos", rx + 14, fMidY);
    ctx.fillStyle = "#dc2626";
    ctx.textAlign = "center";
    ctx.fillText(String(resumo.totalNaoRevObs), rx + 585, fMidY);
    ctx.fillStyle = "#0f172a";
    ctx.textAlign = "right";
    ctx.fillText("100,0%", rx + rightW - 16, fMidY);
  }

  return canvas;
}

window.copiarPrintResumoAnalitico = async () => {
  if (!ultimoResumoAnalitico) return;
  const btn = document.getElementById("btnCopiarPrintResumo");
  const txtOrig = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = "Gerando print...";
  }

  try {
    const canvas = gerarCanvasResumoAnalitico(ultimoResumoAnalitico);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Nao foi possivel gerar a imagem.");

    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      if (btn) {
        btn.innerHTML = "✓ Print Copiado! (Cole no Zap)";
        btn.style.background = "#15803d";
        setTimeout(() => {
          btn.innerHTML = txtOrig;
          btn.style.background = "";
          btn.disabled = false;
        }, 3500);
        return;
      }
    } else {
      throw new Error("Clipboard de imagem indisponivel neste navegador.");
    }
  } catch (err) {
    try {
      const canvas = gerarCanvasResumoAnalitico(ultimoResumoAnalitico);
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = "Resumo_Insucessos_SRJ15_" + (document.getElementById("filtroData")?.value || obterDataHojeISO()) + ".png";
      document.body.appendChild(a);
      a.click();
      a.remove();
      alert("O navegador bloqueou a copia direta da imagem, entao baixamos o print PNG automaticamente para voce anexar no WhatsApp!");
    } catch (_) {
      alert("Erro ao gerar print: " + err.message);
    }
  } finally {
    if (btn && btn.disabled && btn.innerHTML === "Gerando print...") {
      btn.disabled = false;
      btn.innerHTML = txtOrig;
    }
  }
};

function renderizarResumoAnaliticoPacotes(pacotesBase) {
  const tabela = document.getElementById("tabelaPacotes");
  if (!tabela) return;

  const containerAlvo = tabela.closest(".tab-panel") || tabela.parentElement;
  if (!containerAlvo) return;

  let pontoInsercao = tabela;
  while (pontoInsercao.parentElement && pontoInsercao.parentElement !== containerAlvo) {
    pontoInsercao = pontoInsercao.parentElement;
  }

  let painelResumo = document.getElementById("painelResumoAnaliticoPacotes");
  if (!painelResumo) {
    painelResumo = document.createElement("div");
    painelResumo.id = "painelResumoAnaliticoPacotes";
    painelResumo.className = "card";
    painelResumo.style.cssText = "background:#fff;border-radius:12px;padding:16px 18px;box-shadow:0 2px 8px rgba(15,23,42,0.06);margin-bottom:16px;border-top:4px solid #2563eb;";
    containerAlvo.insertBefore(painelResumo, pontoInsercao);
  }

  const recolhido = painelResumo.dataset.recolhido === "1";

  const totalGeral = pacotesBase.length;
  const mapaMotivos = new Map();
  pacotesBase.forEach(p => {
    const mot = normalizarMotivo(p.motivo);
    if (!mapaMotivos.has(mot)) {
      mapaMotivos.set(mot, { motivo: mot, total: 0, rev: 0, naoRev: 0, abertos: 0 });
    }
    const item = mapaMotivos.get(mot);
    item.total++;
    if (p.situacao === "Revertido") item.rev++;
    else if (p.situacao === "Não Revertido") item.naoRev++;
    else item.abertos++;
  });

  const listaMotivos = Array.from(mapaMotivos.values()).sort((a, b) => b.total - a.total);
  const totRev = listaMotivos.reduce((s, x) => s + x.rev, 0);
  const totNaoRev = listaMotivos.reduce((s, x) => s + x.naoRev, 0);
  const totAbertos = listaMotivos.reduce((s, x) => s + x.abertos, 0);

  const linhasMotivosHtml = listaMotivos.map(m => {
    const perc = totalGeral > 0 ? ((m.total / totalGeral) * 100).toFixed(2).replace(".", ",") + "%" : "0,00%";
    const badgeRev = m.rev > 0 ? '<span class="pill-num pill-ok">' + m.rev + '</span>' : '<span class="text-muted">0</span>';
    const badgeNaoRev = m.naoRev > 0 ? '<span class="pill-num pill-bad">' + m.naoRev + '</span>' : '<span class="text-muted">0</span>';
    return '<tr>' +
      '<td><strong>' + escaparHtml(m.motivo) + '</strong></td>' +
      '<td style="text-align:center;"><strong>' + m.total + '</strong></td>' +
      '<td style="text-align:right;color:#475569;">' + perc + '</td>' +
      '<td style="text-align:center;">' + badgeRev + '</td>' +
      '<td style="text-align:center;">' + badgeNaoRev + '</td>' +
      '<td style="text-align:center;color:#475569;">' + m.abertos + '</td>' +
    '</tr>';
  }).join("") || '<tr><td colspan="6" class="text-muted">Nenhum insucesso registrado neste filtro.</td></tr>';

  const rodapeMotivosHtml = listaMotivos.length > 0
    ? '<tr style="background:#f1f5f9;font-weight:700;border-top:2px solid #cbd5e1;">' +
        '<td>Total Geral</td>' +
        '<td style="text-align:center;">' + totalGeral + '</td>' +
        '<td style="text-align:right;">100,00%</td>' +
        '<td style="text-align:center;color:#16a34a;">' + totRev + '</td>' +
        '<td style="text-align:center;color:#dc2626;">' + totNaoRev + '</td>' +
        '<td style="text-align:center;">' + totAbertos + '</td>' +
      '</tr>'
    : "";

  const pacsNaoRev = pacotesBase.filter(p => p.situacao === "Não Revertido");
  const mapaObs = new Map();
  pacsNaoRev.forEach(p => {
    const obsTexto = obterObservacaoNaoRevertidoPacote(p);
    const chave = obsTexto.toLowerCase().replace(/\s+/g, " ").trim();
    if (!mapaObs.has(chave)) {
      mapaObs.set(chave, {
        texto: obsTexto,
        qtd: 0,
        motivos: new Set(),
        transportadoras: new Set(),
        rotas: new Set()
      });
    }
    const g = mapaObs.get(chave);
    g.qtd++;
    g.motivos.add(normalizarMotivo(p.motivo));
    if (p.transportadora) g.transportadoras.add(p.transportadora);
    if (p.rota) g.rotas.add(p.rota);
  });

  const listaObs = Array.from(mapaObs.values()).sort((a, b) => b.qtd - a.qtd).map(o => {
    const metaTags = [
      Array.from(o.motivos).join(", "),
      Array.from(o.transportadoras).join(", "),
      Array.from(o.rotas).slice(0, 4).join(", ") + (o.rotas.size > 4 ? " +" + (o.rotas.size - 4) : "")
    ].filter(Boolean).join(" • ");
    return { texto: o.texto, qtd: o.qtd, metaTags };
  });
  const totalNaoRevObs = pacsNaoRev.length;

  ultimoResumoAnalitico = {
    totalGeral,
    totRev,
    totNaoRev,
    totAbertos,
    listaMotivos,
    listaObs,
    totalNaoRevObs
  };

  const linhasObsHtml = listaObs.map(o => {
    const perc = totalNaoRevObs > 0 ? ((o.qtd / totalNaoRevObs) * 100).toFixed(1).replace(".", ",") + "%" : "0,0%";

    return '<tr>' +
      '<td>' +
        '<div style="font-weight:600;color:#1e293b;line-height:1.35;">' + escaparHtml(o.texto) + '</div>' +
        '<div style="font-size:11px;color:#64748b;margin-top:2px;">' + escaparHtml(o.metaTags) + '</div>' +
      '</td>' +
      '<td style="text-align:center;"><span class="pill-num pill-bad">' + o.qtd + '</span></td>' +
      '<td style="text-align:right;color:#475569;font-weight:600;">' + perc + '</td>' +
    '</tr>';
  }).join("") || '<tr><td colspan="3" class="text-muted">Nenhum pacote Não Revertido neste filtro.</td></tr>';

  const rodapeObsHtml = listaObs.length > 0
    ? '<tr style="background:#f1f5f9;font-weight:700;border-top:2px solid #cbd5e1;">' +
        '<td>Total Não Revertidos</td>' +
        '<td style="text-align:center;color:#dc2626;">' + totalNaoRevObs + '</td>' +
        '<td style="text-align:right;">100,0%</td>' +
      '</tr>'
    : "";

  painelResumo.innerHTML =
    '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;' + (recolhido ? '' : 'margin-bottom:14px;') + '">' +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
        '<h3 style="margin:0;">RESUMO ANALÍTICO DE INSUCESSOS &amp; JUSTIFICATIVAS</h3>' +
        '<span class="status-pill st-tratativa">Total: ' + totalGeral + '</span>' +
        '<span class="status-pill st-revertido">Revertidos: ' + totRev + '</span>' +
        '<span class="status-pill st-naorevertido">Não Rev.: ' + totNaoRev + '</span>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:8px;">' +
        '<button type="button" id="btnCopiarPrintResumo" class="btn btn-green btn-sm">📸 Copiar Print (WhatsApp)</button>' +
        '<button type="button" id="btnToggleResumoAnaliticoPacotes" class="btn btn-light btn-sm">' +
          (recolhido ? 'Mostrar Quadros' : 'Recolher Quadros') +
        '</button>' +
      '</div>' +
    '</div>' +
    '<div id="corpoResumoAnaliticoPacotes" class="' + (recolhido ? 'hidden' : '') + '" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px;align-items:start;">' +
      '<div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fff;">' +
        '<div style="background:#f8fafc;padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:12px;font-weight:700;color:#334155;">' +
          '1. OCORRÊNCIAS POR MOTIVO (TOTAL vs. REVERSÃO)' +
        '</div>' +
        '<div style="max-height:340px;overflow-y:auto;">' +
          '<table class="data-table" style="margin:0;font-size:12px;">' +
            '<thead><tr>' +
              '<th>Motivo</th><th style="text-align:center;">Total</th><th style="text-align:right;">%</th>' +
              '<th style="text-align:center;">Rev.</th><th style="text-align:center;">Não Rev.</th><th style="text-align:center;">Abertos</th>' +
            '</tr></thead>' +
            '<tbody>' + linhasMotivosHtml + rodapeMotivosHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
      '<div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fff;">' +
        '<div style="background:#fef2f2;padding:8px 12px;border-bottom:1px solid #fecaca;font-size:12px;font-weight:700;color:#991b1b;">' +
          '2. OBSERVAÇÕES DOS NÃO REVERTIDOS (' + totalNaoRevObs + ')' +
        '</div>' +
        '<div style="max-height:340px;overflow-y:auto;">' +
          '<table class="data-table" style="margin:0;font-size:12px;">' +
            '<thead><tr>' +
              '<th>Observação / Justificativa</th><th style="text-align:center;">Qtd.</th><th style="text-align:right;">%</th>' +
            '</tr></thead>' +
            '<tbody>' + linhasObsHtml + rodapeObsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';

  const btnPrint = document.getElementById("btnCopiarPrintResumo");
  if (btnPrint) {
    btnPrint.onclick = window.copiarPrintResumoAnalitico;
  }

  const btnToggle = document.getElementById("btnToggleResumoAnaliticoPacotes");
  if (btnToggle) {
    btnToggle.onclick = () => {
      painelResumo.dataset.recolhido = painelResumo.dataset.recolhido === "1" ? "0" : "1";
      renderizarResumoAnaliticoPacotes(pacotesBase);
    };
  }
}

function atualizarBotaoAcaoMassa() {
  const btn = document.getElementById("btnAbrirTratativaMassa");
  if (!btn) return;
  const qtd = pacotesSelecionadosMassa.size;
  btn.disabled = qtd === 0;
  btn.textContent = qtd > 0
    ? "Alterar Status em Massa (" + qtd + " selecionado(s))"
    : "Alterar Status em Massa (0)";
  btn.style.opacity = qtd > 0 ? "1" : "0.55";
  btn.style.cursor = qtd > 0 ? "pointer" : "not-allowed";
}

window.ordenarPacotesPor = (campo) => {
  if (sortPacotes.campo === campo) {
    sortPacotes.direcao = sortPacotes.direcao === "asc" ? "desc" : "asc";
  } else {
    sortPacotes = { campo, direcao: (campo === "atualizado" || campo === "data") ? "desc" : "asc" };
  }
  renderizarTudo();
};

function renderizarTabelaPacotes(pacotes) {
  const tabela = document.getElementById("tabelaPacotes");
  if (!tabela) return;

  const idsVisiveis = new Set(pacotes.map(p => p.id_pacote));
  for (const id of Array.from(pacotesSelecionadosMassa)) {
    if (!idsVisiveis.has(id)) pacotesSelecionadosMassa.delete(id);
  }

  if (tabela.parentElement) {
    let barra = tabela.parentElement.querySelector(".barra-acoes-pacotes");
    if (!barra) {
      barra = document.createElement("div");
      barra.className = "barra-acoes-pacotes";
      barra.style.cssText = "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;";
      barra.innerHTML =
        '<div style="display:flex;align-items:center;gap:8px;">' +
          '<button type="button" id="btnAbrirTratativaMassa" class="btn btn-yellow btn-sm" disabled>Alterar Status em Massa (0)</button>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<label for="selectOrdemPacotes" style="font-size:12px;font-weight:700;color:#475569;">ORDENAR:</label>' +
          '<select id="selectOrdemPacotes" style="padding:5px 9px;border-radius:6px;border:1px solid #cbd5e1;font-size:12px;background:#fff;">' +
            '<option value="atualizado_desc">Mais recentes primeiro</option>' +
            '<option value="rota_asc">Rota: A -> Z</option>' +
            '<option value="rota_desc">Rota: Z -> A</option>' +
            '<option value="motorista_asc">Motorista: A -> Z</option>' +
            '<option value="motorista_desc">Motorista: Z -> A</option>' +
            '<option value="motivo_asc">Motivo: A -> Z</option>' +
            '<option value="motivo_desc">Motivo: Z -> A</option>' +
            '<option value="transp_asc">Transportadora: A -> Z</option>' +
            '<option value="sit_asc">Situa\u00e7\u00e3o: A -> Z</option>' +
            '<option value="data_desc">Data: Mais recente</option>' +
            '<option value="data_asc">Data: Mais antiga</option>' +
            '<option value="id_asc">ID Pacote: Crescente</option>' +
            '<option value="id_desc">ID Pacote: Decrescente</option>' +
          '</select>' +
          (isUsuarioAdmin() ? '<button type="button" class="btn btn-primary btn-sm" onclick="abrirModalIncluirPacote()">+ Incluir Pacote Manual</button>' : '') +
        '</div>';
      tabela.parentElement.insertBefore(barra, tabela);
      document.getElementById("btnAbrirTratativaMassa").addEventListener("click", abrirModalTratativaMassa);
      document.getElementById("selectOrdemPacotes").addEventListener("change", (e) => {
        const partes = e.target.value.split("_");
        sortPacotes = { campo: partes[0], direcao: partes[1] };
        renderizarTudo();
      });
    }
    const selOrd = document.getElementById("selectOrdemPacotes");
    const opc = sortPacotes.campo + "_" + sortPacotes.direcao;
    if (selOrd && Array.from(selOrd.options).some(o => o.value === opc)) {
      selOrd.value = opc;
    }
  }

  const trHead = tabela.querySelector("thead tr");
  if (trHead && !trHead.querySelector(".th-chk-massa")) {
    const thChk = document.createElement("th");
    thChk.className = "th-chk-massa";
    thChk.style.cssText = "width:36px;text-align:center;";
    thChk.innerHTML = '<input type="checkbox" id="chkTodosPacotesMassa" title="Selecionar todos os pacotes filtrados" style="width:15px;height:15px;cursor:pointer;">';
    trHead.insertBefore(thChk, trHead.firstChild);

    document.getElementById("chkTodosPacotesMassa").addEventListener("change", (e) => {
      const marcar = e.target.checked;
      tabela.querySelectorAll(".chk-pacote-massa").forEach(chk => {
        chk.checked = marcar;
        if (marcar) pacotesSelecionadosMassa.add(chk.dataset.id);
        else pacotesSelecionadosMassa.delete(chk.dataset.id);
      });
      atualizarBotaoAcaoMassa();
    });
  }

  if (trHead) {
    Array.from(trHead.children).forEach(th => {
      if (th.classList.contains("th-chk-massa")) return;
      if (!th.dataset.baseLabel) th.dataset.baseLabel = th.textContent.trim();
      const base = th.dataset.baseLabel;
      let campo = "";
      if (/^DATA$/i.test(base)) campo = "data";
      else if (/^ROTA$/i.test(base)) campo = "rota";
      else if (/ID.*PACOTE/i.test(base)) campo = "id";
      else if (/^MOTIVO$/i.test(base)) campo = "motivo";
      else if (/MOTORISTA|PLACA/i.test(base)) campo = "motorista";
      else if (/TRANSPORTADORA/i.test(base)) campo = "transp";
      else if (/SITUA/i.test(base)) campo = "sit";

      if (campo) {
        th.style.cursor = "pointer";
        th.onclick = () => window.ordenarPacotesPor(campo);
        const seta = sortPacotes.campo === campo ? (sortPacotes.direcao === "asc" ? " \u25B2" : " \u25BC") : "";
        th.innerText = base + seta;
      }
    });
  }

  const mult = sortPacotes.direcao === "asc" ? 1 : -1;
  const pacotesOrd = [...pacotes].sort((a, b) => {
    const c = sortPacotes.campo;
    if (c === "data") return String(a.data_ocorrencia || "").localeCompare(String(b.data_ocorrencia || "")) * mult;
    if (c === "rota") return String(a.rota || "").localeCompare(String(b.rota || ""), "pt-BR") * mult;
    if (c === "motivo") return String(a.motivo || "").localeCompare(String(b.motivo || ""), "pt-BR") * mult;
    if (c === "motorista") return String(a.motorista || "").localeCompare(String(b.motorista || ""), "pt-BR") * mult;
    if (c === "transp") return String(a.transportadora || "").localeCompare(String(b.transportadora || ""), "pt-BR") * mult;
    if (c === "sit") return String(a.situacao || "").localeCompare(String(b.situacao || ""), "pt-BR") * mult;
    if (c === "id") {
      const nA = Number(a.id_pacote);
      const nB = Number(b.id_pacote);
      if (!isNaN(nA) && !isNaN(nB)) return (nA - nB) * mult;
      return String(a.id_pacote || "").localeCompare(String(b.id_pacote || "")) * mult;
    }
    return (new Date(a.atualizado_em || 0).getTime() - new Date(b.atualizado_em || 0).getTime()) * mult;
  });

  const tbody = tabela.querySelector("tbody");
  tbody.innerHTML = pacotesOrd.map(p => {
    const marcado = pacotesSelecionadosMassa.has(p.id_pacote) ? " checked" : "";
    return '<tr>' +
      '<td style="text-align:center;" onclick="event.stopPropagation()">' +
        '<input type="checkbox" class="chk-pacote-massa" data-id="' + p.id_pacote + '"' + marcado + ' style="width:15px;height:15px;cursor:pointer;">' +
      '</td>' +
      '<td>' + p.data_ocorrencia + '</td>' +
      '<td><strong>' + p.rota + '</strong></td>' +
      '<td><code>' + p.id_pacote + '</code></td>' +
      '<td>' + p.motivo + '</td>' +
      '<td>' + (p.motorista || "-") + '<br><small class="text-muted">' + (p.placa || "") + '</small></td>' +
      '<td>' + p.transportadora + '</td>' +
      '<td>' + renderBadgeSituacao(p.situacao) + '</td>' +
      '<td><button class="btn btn-primary btn-sm" onclick="abrirModalTratativa(\'' +
      p.id_pacote + '\')">Atualizar</button></td></tr>';
  }).join("") || '<tr><td colspan="9" class="text-muted">Nenhum pacote.</td></tr>';

  tbody.querySelectorAll(".chk-pacote-massa").forEach(chk => {
    chk.addEventListener("change", () => {
      if (chk.checked) pacotesSelecionadosMassa.add(chk.dataset.id);
      else pacotesSelecionadosMassa.delete(chk.dataset.id);
      const chkTodos = document.getElementById("chkTodosPacotesMassa");
      if (chkTodos) {
        chkTodos.checked = pacotesOrd.length > 0 && pacotesOrd.every(p => pacotesSelecionadosMassa.has(p.id_pacote));
      }
      atualizarBotaoAcaoMassa();
    });
  });

  const chkTodos = document.getElementById("chkTodosPacotesMassa");
  if (chkTodos) {
    chkTodos.checked = pacotesOrd.length > 0 && pacotesOrd.every(p => pacotesSelecionadosMassa.has(p.id_pacote));
  }
  atualizarBotaoAcaoMassa();
}


function calcularResumoRotaParaMensagem(infoRota, pacsDiaRota) {
  if (!infoRota || !infoRota.rota) {
    return { ds: "-", entregues: "-", pendentes: "-" };
  }
  const revDiaRota = pacsDiaRota.filter(p => p.situacao === "Revertido").length;
  const pendDiaRota = pacsDiaRota.filter(p => p.situacao === "Pendente").length;
  const ativosDiaRota = pacsDiaRota.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;

  const totalR = Number(infoRota.total_pacotes) || 0;
  const entR = Number(infoRota.entregues) || 0;
  const falhasNaoAbsorvidasR = Math.max(0, (Number(infoRota.falhas) || 0) - ativosDiaRota - pendDiaRota);
  const revPendSyncR = Math.min(revDiaRota, falhasNaoAbsorvidasR);
  const entEfetR = totalR > 0 ? Math.min(totalR, entR + revPendSyncR) : (entR + revPendSyncR);
  const dsRotaVal = totalR > 0 ? Number(((entEfetR / totalR) * 100).toFixed(2)) : (Number(infoRota.ds_rota) || 0);

  return {
    ds: (totalR > 0 || infoRota.ds_rota) ? (String(dsRotaVal).replace(".", ",") + "%") : "-",
    entregues: entEfetR,
    pendentes: infoRota.pendentes ?? "-"
  };
}

function agruparPacotesPorRota(rotas, listaPacotes) {
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const grupos = new Map();
  listaPacotes.forEach(p => {
    const chave = p.rota + "__" + p.transportadora;
    if (!grupos.has(chave)) {
      const infoRota = rotas.find(r => r.rota === p.rota && (!dataAlvo || r.data_leitura === dataAlvo))
        || rotas.find(r => r.rota === p.rota)
        || {};
      const pacsDiaRota = state.pacotes.filter(x =>
        x.rota === p.rota &&
        (!dataAlvo || x.data_ocorrencia === dataAlvo) &&
        !isMotivoTransferido(x.motivo)
      );
      const resumoR = calcularResumoRotaParaMensagem(infoRota, pacsDiaRota);
      grupos.set(chave, {
        rota: p.rota,
        transportadora: p.transportadora,
        motorista: p.motorista || infoRota.motorista || "-",
        placa: p.placa || infoRota.placa || "-",
        ds: resumoR.ds,
        entregues: resumoR.entregues,
        pendentes: resumoR.pendentes,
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
  if (!isUsuarioAdmin()) return;
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDiaRota = state.pacotes.filter(p =>
    p.rota === rota &&
    p.transportadora === transportadora &&
    (!dataAlvo || p.data_ocorrencia === dataAlvo) &&
    !isMotivoTransferido(p.motivo)
  );
  const pacs = pacsDiaRota.filter(p =>
    p.situacao !== "Nova falha" && !["Revertido", "Não Revertido", "Pendente"].includes(p.situacao)
  );
  if (pacs.length === 0) return;
  const infoRota = state.rotas.find(r => r.rota === rota && (!dataAlvo || r.data_leitura === dataAlvo)) || {};
  const resumoR = calcularResumoRotaParaMensagem(infoRota, pacsDiaRota);
  const g = {
    rota, transportadora,
    motorista: pacs[0]?.motorista || infoRota.motorista || "-",
    placa: pacs[0]?.placa || infoRota.placa || "-",
    ds: resumoR.ds,
    entregues: resumoR.entregues,
    pendentes: resumoR.pendentes,
    pacotes: pacs
  };
  await navigator.clipboard.writeText(montarMensagemWhatsapp(g, "REFORCO DE COBRANCA"));
  alert("Lembrete copiado para o WhatsApp (" + rota + " - " + pacs.length + " pacote(s))!");
};

function renderizarCentralCobrancas(rotas, pacotes) {
  if (!isUsuarioAdmin()) return;
  const container = document.getElementById("listaCobrancasAgrupadas");
  if (!container) return;
  container.style.display = "block";

  const divergencias = obterDivergenciasRotas(rotas);
  renderizarBannerDivergencias(container.parentElement, divergencias);

  const novas = pacotes.filter(p => p.situacao === "Nova falha");
  const aguardando = pacotes.filter(p => p.situacao !== "Nova falha" && !["Revertido", "Não Revertido", "Pendente"].includes(p.situacao));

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
      '<td><button class="btn btn-light btn-sm" onclick="verTextoCobranca(\'' + c.id + '\')">Ver</button></td></tr>'
    ).join("");
  }
}

window.verTextoCobranca = (id) => {
  if (!isUsuarioAdmin()) return;
  const c = state.cobrancas.find(x => x.id === id);
  if (c) alert(c.conteudo_mensagem);
};

window.abrirModalCobrancaRota = (rota, transportadora, modo) => {
  if (!isUsuarioAdmin()) return;
  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const pacsDiaRota = state.pacotes.filter(p =>
    p.rota === rota &&
    p.transportadora === transportadora &&
    (!dataAlvo || p.data_ocorrencia === dataAlvo) &&
    !isMotivoTransferido(p.motivo)
  );
  const pacsNovos = pacsDiaRota.filter(p => p.situacao === "Nova falha");
  const pacsAbertos = pacsDiaRota.filter(p => !["Revertido", "Não Revertido", "Pendente"].includes(p.situacao));
  const pacs = (modo === "Nova falha" || pacsNovos.length > 0) ? pacsNovos : pacsAbertos;

  const infoRota = state.rotas.find(r => r.rota === rota && (!dataAlvo || r.data_leitura === dataAlvo)) || {};
  const resumoR = calcularResumoRotaParaMensagem(infoRota, pacsDiaRota);
  cobrancaAtualModal = {
    rota,
    transportadora,
    motorista: pacs[0]?.motorista || infoRota.motorista || "-",
    placa: pacs[0]?.placa || infoRota.placa || "-",
    ds: resumoR.ds,
    entregues: resumoR.entregues,
    pendentes: resumoR.pendentes,
    pacotes: pacs
  };
  document.getElementById("wppModalTitle").innerText = "Cobranca - " + transportadora + " (" + rota + " • " + pacs.length + " pacote(s))";
  document.getElementById("wppTextoGerado").value = montarMensagemWhatsapp(cobrancaAtualModal);
  document.getElementById("modalWhatsapp").classList.remove("hidden");
};

document.getElementById("btnCopiarWppConfirmar").addEventListener("click", async () => {
  const texto = document.getElementById("wppTextoGerado").value;
  if (navigator.clipboard) await navigator.clipboard.writeText(texto).catch(() => {});

  if (!cobrancaAtualModal || !isUsuarioAdmin()) {
    fecharModal("modalWhatsapp");
    alert("Report Hora x Hora copiado!");
    return;
  }

  await supabaseClient.from("cobrancas").insert({
    transportadora: cobrancaAtualModal.transportadora,
    rota: cobrancaAtualModal.rota,
    pacotes_incluidos: cobrancaAtualModal.pacotes.map(p => p.id_pacote),
    conteudo_mensagem: texto,
    resultado_envio: "Copiado para WhatsApp",
    gerado_por: currentProfile.nome_completo
  });
  const novos = cobrancaAtualModal.pacotes.filter(p => p.situacao === "Nova falha");
  if (novos.length > 0) {
    await supabaseClient.from("pacotes")
      .update({ situacao: "Aguardando retorno", atualizado_em: new Date().toISOString() })
      .in("id_pacote", novos.map(p => p.id_pacote));
    await supabaseClient.from("historico").insert(novos.map(p => ({
      id_pacote: p.id_pacote,
      rota: p.rota,
      transportadora: p.transportadora,
      evento: "Cobranca gerada",
      situacao_anterior: "Nova falha",
      situacao_nova: "Aguardando retorno",
      funcionario_responsavel: currentProfile.nome_completo,
      observacoes: "Report copiado"
    })));
  }
  fecharModal("modalWhatsapp");
  await carregarTodosDados();
  alert("Mensagem copiada e " + novos.length + " pacote(s) movido(s) para Aguardando retorno!");
});

function garantirOpcaoPendenteSelect(sel) {
  if (!sel) return;
  if (!Array.from(sel.options).some(o => o.value === "Pendente")) {
    const opt = document.createElement("option");
    opt.value = "Pendente";
    opt.textContent = "Pendente (Reentrega em rota)";
    const optRevAlinhada = Array.from(sel.options).find(o => o.value === "Reversão alinhada");
    if (optRevAlinhada) sel.insertBefore(opt, optRevAlinhada);
    else sel.appendChild(opt);
  }
}

function atualizarObrigatoriedadeObsIndividual(sit) {
  const obsEl = document.getElementById("tratObservacoes");
  if (!obsEl) return;
  obsEl.removeAttribute("required");
  const isNaoRev = sit === "Não Revertido";
  obsEl.placeholder = isNaoRev
    ? "Obrigatório para Não Revertido: descreva detalhadamente o motivo (mín. 10 caracteres)..."
    : "Opcional para este status: adicione uma observação se desejar...";
  const lbl = obsEl.closest(".form-group")?.querySelector("label");
  if (lbl) {
    lbl.textContent = isNaoRev
      ? "Observações Detalhadas (Obrigatório - mín. 10 caracteres)"
      : "Observações Detalhadas (Opcional)";
  }
}

window.abrirModalTratativa = (idPacote) => {
  const p = state.pacotes.find(item => item.id_pacote === idPacote);
  if (!p) return;
  const isAdmin = isUsuarioAdmin();
  if (!isAdmin && p.transportadora !== obterTransportadoraUsuario()) return;

  const selSit = document.getElementById("tratNovaSituacao");
  garantirOpcaoPendenteSelect(selSit);

  document.getElementById("tratPacoteId").value = p.id_pacote;
  document.getElementById("tratRota").value = p.rota;
  document.getElementById("tratTransp").value = p.transportadora;
  document.getElementById("tratSituacaoAnterior").value = p.situacao;
  document.getElementById("tratPacoteResumo").innerHTML =
    "<strong>Pacote:</strong> " + p.id_pacote + " | <strong>Rota:</strong> " + p.rota +
    "<br><strong>Motorista:</strong> " + (p.motorista || "-") + " | <strong>Placa:</strong> " + (p.placa || "-") +
    "<br><strong>Transportadora:</strong> " + p.transportadora +
    " | <strong>Situacao:</strong> " + p.situacao + "<br><strong>Motivo:</strong> " + escaparHtml(normalizarMotivo(p.motivo));
  document.getElementById("tratObservacoes").value = "";

  const statusInicial = (p.situacao && p.situacao !== "Nova falha" && Array.from(selSit.options).some(o => o.value === p.situacao))
    ? p.situacao
    : "Em tratativa";
  selSit.value = statusInicial;
  document.getElementById("grupoJustificativaNaoRev").classList.toggle("hidden", statusInicial !== "Não Revertido");
  atualizarObrigatoriedadeObsIndividual(statusInicial);

  const form = document.getElementById("formTratativa");

  let grpTransf = document.getElementById("grupoTransferirMotoristaAdmin");
  if (!grpTransf) {
    grpTransf = document.createElement("div");
    grpTransf.id = "grupoTransferirMotoristaAdmin";
    grpTransf.style.cssText = "background:#eff6ff;border:1px solid #93c5fd;border-radius:8px;padding:10px;margin-bottom:10px;";
    grpTransf.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<span style="font-size:12px;font-weight:700;color:#1e40af;">🔄 Passar pacote para outro motorista / rota?</span>' +
        '<button type="button" id="btnToggleTransferenciaAdmin" class="btn btn-light btn-sm" style="font-size:11px;padding:4px 8px;border:1px solid #93c5fd;">Alterar Motorista/Rota</button>' +
      '</div>' +
      '<div id="boxCamposTransferenciaAdmin" class="hidden" style="margin-top:10px;display:flex;flex-direction:column;gap:8px;border-top:1px dashed #93c5fd;padding-top:8px;">' +
        '<div>' +
          '<label style="font-size:11px;font-weight:700;color:#1e3a8a;">Puxar dados de uma rota do dia (opcional)</label>' +
          '<select id="tratSelectRotaNova" class="form-control" style="font-size:12px;padding:6px 8px;"></select>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
          '<div>' +
            '<label style="font-size:11px;font-weight:700;color:#1e3a8a;">Nova Rota *</label>' +
            '<input id="tratEditRota" type="text" class="form-control" style="font-size:12px;padding:6px 8px;text-transform:uppercase;">' +
          '</div>' +
          '<div>' +
            '<label style="font-size:11px;font-weight:700;color:#1e3a8a;">Nova Placa</label>' +
            '<input id="tratEditPlaca" type="text" class="form-control" style="font-size:12px;padding:6px 8px;text-transform:uppercase;">' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
          '<div>' +
            '<label style="font-size:11px;font-weight:700;color:#1e3a8a;">Novo Motorista *</label>' +
            '<input id="tratEditMotorista" type="text" class="form-control" style="font-size:12px;padding:6px 8px;">' +
          '</div>' +
          '<div>' +
            '<label style="font-size:11px;font-weight:700;color:#1e3a8a;">Transportadora</label>' +
            '<input id="tratEditTransp" type="text" class="form-control" style="font-size:12px;padding:6px 8px;">' +
          '</div>' +
        '</div>' +
      '</div>';
    form.insertBefore(grpTransf, form.querySelector(".form-group"));

    document.getElementById("btnToggleTransferenciaAdmin").addEventListener("click", () => {
      const box = document.getElementById("boxCamposTransferenciaAdmin");
      const abrindo = box.classList.contains("hidden");
      box.classList.toggle("hidden", !abrindo);
      document.getElementById("btnToggleTransferenciaAdmin").textContent = abrindo ? "Fechar" : "Alterar Motorista/Rota";
    });

    document.getElementById("tratSelectRotaNova").addEventListener("change", (e) => {
      const rCod = e.target.value;
      if (!rCod) return;
      const dtPac = p.data_ocorrencia || document.getElementById("filtroData")?.value || obterDataHojeISO();
      const rObj = state.rotas.find(x => x.rota === rCod && x.data_leitura === dtPac) || state.rotas.find(x => x.rota === rCod);
      if (rObj) {
        document.getElementById("tratEditRota").value = rObj.rota || "";
        document.getElementById("tratEditPlaca").value = rObj.placa || "";
        document.getElementById("tratEditMotorista").value = rObj.motorista || "";
        document.getElementById("tratEditTransp").value = rObj.transportadora || "";
      }
    });
  }

  grpTransf.classList.toggle("hidden", !isAdmin);
  const boxTransf = document.getElementById("boxCamposTransferenciaAdmin");
  if (boxTransf) boxTransf.classList.add("hidden");
  const btnToggleTransf = document.getElementById("btnToggleTransferenciaAdmin");
  if (btnToggleTransf) btnToggleTransf.textContent = "Alterar Motorista/Rota";

  if (isAdmin) {
    const dtPac = p.data_ocorrencia || document.getElementById("filtroData")?.value || obterDataHojeISO();
    const rotasDoDia = state.rotas.filter(r => r.data_leitura === dtPac);
    const selRotaNova = document.getElementById("tratSelectRotaNova");
    selRotaNova.innerHTML =
      '<option value="">-- Selecione para preencher ou edite os campos abaixo --</option>' +
      rotasDoDia.map(r =>
        '<option value="' + escaparHtml(r.rota) + '">' +
          escaparHtml(r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + " | " + r.transportadora + ")") +
        '</option>'
      ).join("");

    document.getElementById("tratEditRota").value = p.rota || "";
    document.getElementById("tratEditPlaca").value = p.placa || "";
    document.getElementById("tratEditMotorista").value = p.motorista || "";
    document.getElementById("tratEditTransp").value = p.transportadora || "";
  }

  const motAtualNorm = normalizarMotivo(p.motivo);
  const isSemMotivo = motAtualNorm === "Motivo n\u00e3o informado";
  let grp = document.getElementById("grupoMotivoReal");
  if (!grp) {
    grp = document.createElement("div");
    grp.id = "grupoMotivoReal";
    grp.className = "form-group";
    const opts = MOTIVOS_INSUCESSO_PADRAO
      .map(m => '<option value="' + escaparHtml(m) + '">' + escaparHtml(m) + '</option>').join("");
    grp.innerHTML = '<label id="lblTratMotivoReal"></label>' +
      '<select id="tratMotivoReal" class="form-control"><option value="">-- Selecione o motivo oficial --</option>' + opts + '</select>';
    form.insertBefore(grp, form.querySelector(".form-group"));
  }
  grp.classList.remove("hidden");
  const lblMotReal = document.getElementById("lblTratMotivoReal");
  if (isSemMotivo) {
    grp.style.cssText = "background:#fef3c7;border:1px solid #f59e0b;padding:10px;border-radius:8px;margin-bottom:10px;";
    if (lblMotReal) {
      lblMotReal.style.cssText = "color:#92400e;font-weight:700;";
      lblMotReal.textContent = "Motivo do Insucesso (Obrigat\u00f3rio \u2014 motivo n\u00e3o identificado)";
    }
    document.getElementById("tratMotivoReal").value = "";
  } else {
    grp.style.cssText = "background:#f8fafc;border:1px solid #cbd5e1;padding:10px;border-radius:8px;margin-bottom:10px;";
    if (lblMotReal) {
      lblMotReal.style.cssText = "color:#334155;font-weight:700;";
      lblMotReal.textContent = "Motivo do Insucesso (altere se necess\u00e1rio)";
    }
    document.getElementById("tratMotivoReal").value = MOTIVOS_INSUCESSO_PADRAO.includes(motAtualNorm) ? motAtualNorm : "";
  }
  const selJustIndiv = document.getElementById("tratJustificativa");
  if (selJustIndiv) {
    selJustIndiv.innerHTML = obterListaJustificativasNaoRevertido()
      .map(j => '<option value="' + escaparHtml(j) + '">' + escaparHtml(j) + '</option>').join("");
  }


  document.getElementById("modalTratativa").classList.remove("hidden");
};

document.getElementById("tratNovaSituacao").addEventListener("change", (e) => {
  document.getElementById("grupoJustificativaNaoRev").classList.toggle("hidden", e.target.value !== "Não Revertido");
  atualizarObrigatoriedadeObsIndividual(e.target.value);
});

document.getElementById("formTratativa").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idPacote = document.getElementById("tratPacoteId").value;
  const pacOrig = state.pacotes.find(item => item.id_pacote === idPacote) || {};

  const motivoAnteriorNorm = normalizarMotivo(pacOrig.motivo);
  const selMotReal = document.getElementById("tratMotivoReal");
  const novoMot = selMotReal ? selMotReal.value : "";
  if (!novoMot || !MOTIVOS_INSUCESSO_PADRAO.includes(novoMot)) {
    alert("Selecione um dos 17 motivos oficiais de insucesso antes de salvar!");
    return;
  }
  const houveAlteracaoMotivo = novoMot !== motivoAnteriorNorm;

  const isAdmin = isUsuarioAdmin();
  let rotaFinal = document.getElementById("tratRota").value;
  let transpFinal = document.getElementById("tratTransp").value;
  let motoristaFinal = pacOrig.motorista || "";
  let placaFinal = pacOrig.placa || "";
  let houveTransferenciaDriver = false;

  if (isAdmin && document.getElementById("tratEditRota")) {
    const rotaEdit = document.getElementById("tratEditRota").value.trim().toUpperCase();
    const placaEdit = document.getElementById("tratEditPlaca").value.trim().toUpperCase();
    const motoristaEdit = document.getElementById("tratEditMotorista").value.trim();
    const transpEdit = normalizarTransportadora(document.getElementById("tratEditTransp").value.trim());

    if (rotaEdit && rotaEdit !== (pacOrig.rota || "").trim().toUpperCase()) {
      rotaFinal = rotaEdit;
      houveTransferenciaDriver = true;
    }
    if (motoristaEdit !== (pacOrig.motorista || "").trim()) {
      motoristaFinal = motoristaEdit;
      houveTransferenciaDriver = true;
    }
    if (placaEdit !== (pacOrig.placa || "").trim().toUpperCase()) {
      placaFinal = placaEdit;
      houveTransferenciaDriver = true;
    }
    if (transpEdit && transpEdit !== "Nao identificada" && transpEdit !== (pacOrig.transportadora || "").trim()) {
      transpFinal = transpEdit;
      houveTransferenciaDriver = true;
    }
  }

  const sitAnterior = document.getElementById("tratSituacaoAnterior").value;
  const sitSolicitada = document.getElementById("tratNovaSituacao").value;
  const observacoes = document.getElementById("tratObservacoes").value.trim();
  const justificativa = sitSolicitada === "N\u00e3o Revertido" ? document.getElementById("tratJustificativa").value : null;

  const isNaoRev = sitSolicitada === "N\u00e3o Revertido";
  if (isNaoRev && observacoes.length < 10) {
    alert("Para N\u00e3o Revertido, escreva uma observa\u00e7\u00e3o com pelo menos 10 caracteres.");
    return;
  }

  const tagMotivoObs = houveAlteracaoMotivo
    ? " [Motivo alterado: " + motivoAnteriorNorm + " -> " + novoMot + "]"
    : "";
  const tagTransfObs = houveTransferenciaDriver
    ? " [Transferido: " + (pacOrig.rota || "-") + " / " + (pacOrig.motorista || "-") + " (" + (pacOrig.placa || "-") + ") -> " + rotaFinal + " / " + (motoristaFinal || "-") + " (" + (placaFinal || "-") + ")]"
    : "";
  const obsBase = observacoes || (
    houveTransferenciaDriver
      ? "Motorista/rota atualizado pela gestao"
      : (houveAlteracaoMotivo ? ("Motivo atualizado para " + novoMot) : ("Status atualizado para " + sitSolicitada))
  );
  const obsRegistro = obsBase + tagMotivoObs + tagTransfObs;

  let sitFinal = sitAnterior;
  const camposUpdatePacote = { atualizado_em: new Date().toISOString() };
  let precisaUpdatePacote = false;

  if (!isNaoRev || isAdmin) {
    sitFinal = sitSolicitada;
    camposUpdatePacote.situacao = sitFinal;
    precisaUpdatePacote = true;
  }

  if (houveAlteracaoMotivo) {
    camposUpdatePacote.motivo = novoMot;
    precisaUpdatePacote = true;
  }

  if (houveTransferenciaDriver) {
    camposUpdatePacote.rota = rotaFinal;
    camposUpdatePacote.motorista = motoristaFinal;
    camposUpdatePacote.placa = placaFinal;
    camposUpdatePacote.transportadora = transpFinal;
    precisaUpdatePacote = true;
  }

  if (precisaUpdatePacote) {
    const { error: errPac } = await supabaseClient.from("pacotes")
      .update(camposUpdatePacote)
      .eq("id_pacote", idPacote);
    if (errPac) {
      alert("Erro ao atualizar pacote: " + errPac.message);
      return;
    }
  }

  const { error: errTrat } = await supabaseClient.from("tratativas").insert({
    id_pacote: idPacote,
    rota: rotaFinal,
    transportadora: transpFinal,
    situacao_solicitada: sitSolicitada,
    motivo_nao_reversao: justificativa,
    observacoes_detalhadas: obsRegistro,
    funcionario_responsavel: currentProfile.nome_completo,
    criado_por_uid: currentUser.id,
    situacao_aprovacao: isNaoRev ? (isAdmin ? "Aprovada" : "Aguardando aprova\u00e7\u00e3o") : "N/A",
    responsavel_decisao_gestao: (isNaoRev && isAdmin) ? currentProfile.nome_completo : null,
    data_hora_decisao: (isNaoRev && isAdmin) ? new Date().toISOString() : null
  });
  if (errTrat) {
    alert("Erro ao registrar tratativa: " + errTrat.message);
    return;
  }

  let eventoHist = "Atualizacao tratativa";
  if (isNaoRev && !isAdmin) eventoHist = "Solicitacao Nao Revertido";
  else if (houveTransferenciaDriver) eventoHist = "Transferencia de motorista/rota";
  else if (houveAlteracaoMotivo) eventoHist = "Alteracao de motivo/tratativa";

  await supabaseClient.from("historico").insert({
    id_pacote: idPacote,
    rota: rotaFinal,
    transportadora: transpFinal,
    evento: eventoHist,
    situacao_anterior: sitAnterior,
    situacao_nova: isNaoRev && !isAdmin ? sitAnterior + " (Aguardando aprovacao)" : sitFinal,
    funcionario_responsavel: currentProfile.nome_completo,
    justificativa,
    observacoes: obsRegistro
  });
  fecharModal("modalTratativa");
  await carregarTodosDados();

  let msgFinal = "Tratativa registrada!";
  if (isNaoRev && !isAdmin) msgFinal = "Solicitacao de Nao Revertido enviada para aprovacao da Gestao SRJ15!";
  else if (houveTransferenciaDriver) msgFinal = "Pacote transferido para " + (motoristaFinal || rotaFinal) + " e tratativa salva!";
  else if (houveAlteracaoMotivo) msgFinal = "Motivo alterado para '" + novoMot + "' e tratativa registrada!";
  alert(msgFinal);
});


function abrirModalTratativaMassa() {
  const selecionados = state.pacotes.filter(p => pacotesSelecionadosMassa.has(p.id_pacote));
  if (selecionados.length === 0) return;

  let modal = document.getElementById("modalTratativaMassa");
  if (!modal) {
    const styleTag = document.createElement("style");
    styleTag.textContent = "#modalTratativaMassa:not(.hidden){display:flex !important;}";
    document.head.appendChild(styleTag);

    modal = document.createElement("div");
    modal.id = "modalTratativaMassa";
    modal.className = "modal-backdrop hidden";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML =
      '<div class="modal-card" style="background:#fff;border-radius:12px;max-width:520px;width:100%;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,0.25);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">' +
          '<h3 id="massaModalTitulo" style="margin:0;">Alterar Status em Massa</h3>' +
          '<button type="button" class="btn btn-light btn-sm" onclick="fecharModal(\'modalTratativaMassa\')">X</button>' +
        '</div>' +
        '<div id="massaResumoPacotes" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;max-height:110px;overflow-y:auto;font-size:12px;color:#334155;margin-bottom:12px;"></div>' +
        '<div style="display:flex;flex-direction:column;gap:10px;">' +
          '<div id="massaGrupoMotivoReal" class="hidden" style="background:#fef3c7;border:1px solid #f59e0b;padding:10px;border-radius:8px;">' +
            '<label style="font-size:12px;font-weight:700;color:#92400e;">Motivo Real (para pacotes sem motivo informado)</label>' +
            '<select id="massaMotivoReal" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:4px;"></select>' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;font-weight:700;">Nova Situação para Todos *</label>' +
            '<select id="massaNovaSituacao" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:4px;">' +
              '<option value="Em tratativa">Em tratativa</option>' +
              '<option value="Pendente">Pendente (Reentrega em rota)</option>' +
              '<option value="Reversão alinhada">Reversão alinhada</option>' +
              '<option value="Revertido">Revertido</option>' +
              '<option value="Não Revertido">Não Revertido</option>' +
            '</select>' +
          '</div>' +
          '<div id="massaGrupoJustificativa" class="hidden">' +
            '<label style="font-size:12px;font-weight:700;">Justificativa de Não Reversão *</label>' +
            '<select id="massaJustificativa" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:4px;"></select>' +
          '</div>' +
          '<div>' +
            '<label id="lblMassaObs" style="font-size:12px;font-weight:700;">Observações (Opcional)</label>' +
            '<textarea id="massaObservacoes" rows="3" placeholder="Opcional para este status..." style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:4px;"></textarea>' +
          '</div>' +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">' +
            '<button type="button" class="btn btn-light" onclick="fecharModal(\'modalTratativaMassa\')">Cancelar</button>' +
            '<button type="button" id="btnConfirmarTratativaMassa" class="btn btn-primary">Aplicar em Todos</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    const optsMot = MOTIVOS_INSUCESSO_PADRAO
      .map(m => '<option value="' + m + '">' + m + '</option>').join("");
    document.getElementById("massaMotivoReal").innerHTML = '<option value="">-- Selecione o motivo real --</option>' + optsMot;

    document.getElementById("massaNovaSituacao").addEventListener("change", (e) => {
      const isNaoRev = e.target.value === "Não Revertido";
      document.getElementById("massaGrupoJustificativa").classList.toggle("hidden", !isNaoRev);
      document.getElementById("lblMassaObs").textContent = isNaoRev
        ? "Observações Detalhadas (Obrigatório - mín. 10 caracteres)"
        : "Observações (Opcional)";
      document.getElementById("massaObservacoes").placeholder = isNaoRev
        ? "Obrigatório para Não Revertido: descreva o motivo (mín. 10 caracteres)..."
        : "Opcional para este status...";
    });

    document.getElementById("btnConfirmarTratativaMassa").addEventListener("click", async () => {
      const listaAlvo = state.pacotes.filter(p => pacotesSelecionadosMassa.has(p.id_pacote));
      if (listaAlvo.length === 0) return;

      const grpMot = document.getElementById("massaGrupoMotivoReal");
      let motivoRealEscolhido = "";
      if (grpMot && !grpMot.classList.contains("hidden")) {
        motivoRealEscolhido = document.getElementById("massaMotivoReal").value;
        if (!motivoRealEscolhido) {
          alert("Selecione o Motivo Real para os pacotes sem motivo informado.");
          return;
        }
      }

      const sitSolicitada = document.getElementById("massaNovaSituacao").value;
      const isNaoRev = sitSolicitada === "Não Revertido";
      const observacoes = document.getElementById("massaObservacoes").value.trim();
      const justificativa = isNaoRev ? document.getElementById("massaJustificativa").value : null;

      if (isNaoRev && observacoes.length < 10) {
        alert("Para Não Revertido, escreva uma observação com pelo menos 10 caracteres.");
        return;
      }

      const btnSalvar = document.getElementById("btnConfirmarTratativaMassa");
      btnSalvar.disabled = true;
      btnSalvar.textContent = "Salvando...";

      try {
        const isAdmin = isUsuarioAdmin();
        const obsRegistro = observacoes || ("Atualizado em massa para " + sitSolicitada);
        const agoraISO = new Date().toISOString();

        if (motivoRealEscolhido) {
          const idsSemMotivo = listaAlvo
            .filter(p => normalizarMotivo(p.motivo) === "Motivo não informado")
            .map(p => p.id_pacote);
          if (idsSemMotivo.length > 0) {
            const { error: errMotMassa } = await supabaseClient.from("pacotes").update({ motivo: motivoRealEscolhido }).in("id_pacote", idsSemMotivo);
            if (errMotMassa) {
              alert("Erro ao atualizar motivo em massa: " + errMotMassa.message);
              return;
            }
          }
        }

        if (!isNaoRev || isAdmin) {
          const { error: errPacMassa } = await supabaseClient.from("pacotes")
            .update({ situacao: sitSolicitada, atualizado_em: agoraISO })
            .in("id_pacote", listaAlvo.map(p => p.id_pacote));
          if (errPacMassa) {
            alert("Erro ao atualizar status dos pacotes: " + errPacMassa.message);
            return;
          }
        }

        const linhasTrat = listaAlvo.map(p => ({
          id_pacote: p.id_pacote,
          rota: p.rota,
          transportadora: p.transportadora,
          situacao_solicitada: sitSolicitada,
          motivo_nao_reversao: justificativa,
          observacoes_detalhadas: obsRegistro,
          funcionario_responsavel: currentProfile.nome_completo,
          criado_por_uid: currentUser.id,
          situacao_aprovacao: isNaoRev ? (isAdmin ? "Aprovada" : "Aguardando aprovação") : "N/A",
          responsavel_decisao_gestao: (isNaoRev && isAdmin) ? currentProfile.nome_completo : null,
          data_hora_decisao: (isNaoRev && isAdmin) ? agoraISO : null
        }));

        const { error: errTrat } = await supabaseClient.from("tratativas").insert(linhasTrat);
        if (errTrat) {
          alert("Erro ao registrar tratativas: " + errTrat.message);
          return;
        }

        const linhasHist = listaAlvo.map(p => ({
          id_pacote: p.id_pacote,
          rota: p.rota,
          transportadora: p.transportadora,
          evento: isNaoRev && !isAdmin ? "Solicitacao Nao Revertido (Massa)" : "Atualizacao tratativa (Massa)",
          situacao_anterior: p.situacao,
          situacao_nova: isNaoRev && !isAdmin ? p.situacao + " (Aguardando aprovacao)" : sitSolicitada,
          funcionario_responsavel: currentProfile.nome_completo,
          justificativa,
          observacoes: obsRegistro
        }));
        await supabaseClient.from("historico").insert(linhasHist);

        pacotesSelecionadosMassa.clear();
        fecharModal("modalTratativaMassa");
        await carregarTodosDados();
        alert(
          isNaoRev && !isAdmin
            ? listaAlvo.length + " solicitacao(oes) de Nao Revertido enviada(s) para aprovacao da Gestao SRJ15!"
            : listaAlvo.length + " pacote(s) atualizado(s) para '" + sitSolicitada + "'!"
        );
      } finally {
        btnSalvar.disabled = false;
        btnSalvar.textContent = "Aplicar em Todos";
      }
    });
  }

  document.getElementById("massaModalTitulo").textContent = "Alterar Status em Massa (" + selecionados.length + " pacote(s))";
  document.getElementById("massaResumoPacotes").innerHTML = selecionados
    .map(p => '<span style="display:inline-block;background:#e2e8f0;padding:2px 6px;border-radius:4px;margin:2px;"><b>' + p.id_pacote + '</b> (' + p.rota + ')</span>')
    .join(" ");

  const temSemMotivo = selecionados.some(p => normalizarMotivo(p.motivo) === "Motivo não informado");
  document.getElementById("massaGrupoMotivoReal").classList.toggle("hidden", !temSemMotivo);
  document.getElementById("massaMotivoReal").value = "";

  const justs = obterListaJustificativasNaoRevertido();
  document.getElementById("massaJustificativa").innerHTML =
    justs.map(j => '<option value="' + escaparHtml(j) + '">' + escaparHtml(j) + '</option>').join("");

  const selMassa = document.getElementById("massaNovaSituacao");
  selMassa.value = "Em tratativa";
  document.getElementById("massaObservacoes").value = "";
  selMassa.dispatchEvent(new Event("change"));

  modal.classList.remove("hidden");
}

function renderizarAprovacoesPendentes() {
  if (!isUsuarioAdmin()) return;
  const container = document.getElementById("listaAprovacoesPendentes");
  if (!container) return;
  const pendentes = state.tratativas.filter(t => t.situacao_aprovacao === "Aguardando aprovação");
  container.innerHTML = pendentes.map(t =>
    '<div class="aprov-card"><div style="flex:1;">' +
    '<div><strong>Pacote:</strong> <code>' + t.id_pacote + '</code>' +
    ' | <strong>Rota:</strong> ' + t.rota +
    ' | <strong>Transportadora:</strong> ' + t.transportadora + '</div>' +
    '<div style="margin-top:4px;"><strong>Justificativa:</strong> ' +
    '<span class="text-red">' + t.motivo_nao_reversao + '</span></div>' +
    '<div style="font-size:12px; color:#555;">Solicitado por: ' + t.funcionario_responsavel + '</div>' +
    '<div class="aprov-obs">"' + t.observacoes_detalhadas + '"</div></div>' +
    '<div style="display:flex; flex-direction:column; gap:8px;">' +
    '<button class="btn btn-green" onclick="decidirNaoRevertido(\'' + t.id + '\', \'' + t.id_pacote + '\', \'' + t.rota + '\', \'' + t.transportadora + '\', true)">Aprovar</button>' +
    '<button class="btn btn-red" onclick="decidirNaoRevertido(\'' + t.id + '\', \'' + t.id_pacote + '\', \'' + t.rota + '\', \'' + t.transportadora + '\', false)">Rejeitar</button></div></div>'
  ).join("") || '<p class="text-muted">Nenhuma solicitacao pendente.</p>';
}

window.decidirNaoRevertido = async (tratId, idPacote, rota, transp, aprovado) => {
  if (!isUsuarioAdmin()) return;
  const obsGestao = prompt(aprovado ? "Observacao da gestao (opcional):" : "Motivo da rejeicao (obrigatorio):");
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
    id_pacote: idPacote,
    rota,
    transportadora: transp,
    evento: aprovado ? "Nao Revertido APROVADO" : "Nao Revertido REJEITADO",
    situacao_anterior: "Aguardando aprovacao",
    situacao_nova: aprovado ? "Não Revertido" : "Mantido em tratativa",
    funcionario_responsavel: currentProfile.nome_completo,
    observacoes: obsGestao || "-"
  });
  await carregarTodosDados();
};

function extrairDataLocalISO(dataHoraStr) {
  if (!dataHoraStr) return "";
  const d = new Date(dataHoraStr);
  if (isNaN(d.getTime())) return String(dataHoraStr).slice(0, 10);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function renderizarHistorico() {
  if (!isUsuarioAdmin()) return;
  const tbody = document.querySelector("#tabelaHistorico tbody");
  if (!tbody) return;
  const dataF = document.getElementById("filtroData")?.value || "";
  const cicloF = document.getElementById("filtroCiclo")?.value || "";
  const transpF = document.getElementById("filtroTransportadora")?.value || "";
  const buscaF = (document.getElementById("filtroBusca")?.value || "").trim().toLowerCase();

  const lista = state.historico.filter(h => {
    const dataH = extrairDataLocalISO(h.data_hora);
    if (dataF && dataH !== dataF) return false;
    if (cicloF && !String(h.rota || "").includes(cicloF)) return false;
    if (transpF && h.transportadora !== transpF) return false;
    if (buscaF) {
      const txt = [h.id_pacote, h.rota, h.transportadora, h.evento, h.funcionario_responsavel, h.justificativa, h.observacoes]
        .filter(Boolean).join(" ").toLowerCase();
      if (!txt.includes(buscaF)) return false;
    }
    return true;
  });

  tbody.innerHTML = lista.map(h =>
    '<tr><td>' + new Date(h.data_hora).toLocaleString("pt-BR") + '</td>' +
    '<td><code>' + h.id_pacote + '</code></td><td>' + h.rota + '</td>' +
    '<td>' + h.transportadora + '</td><td><strong>' + h.evento + '</strong></td>' +
    '<td>' + (h.situacao_anterior || "-") + ' -> ' + (h.situacao_nova || "-") + '</td>' +
    '<td>' + h.funcionario_responsavel + '</td>' +
    '<td>' + (h.justificativa ? '[' + h.justificativa + '] ' : "") + (h.observacoes || "") + '</td></tr>'
  ).join("") || '<tr><td colspan="8" class="text-muted">Nenhum registro de auditoria para os filtros selecionados.</td></tr>';
}

document.getElementById("cadRole").addEventListener("change", (e) => {
  document.getElementById("cadGrupoTransp").classList.toggle("hidden", e.target.value === "admin_srj15");
});

document.getElementById("formNovoUsuario").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!isUsuarioAdmin()) return;
  const nome = document.getElementById("cadNome").value.trim();
  const email = document.getElementById("cadEmail").value.trim();
  const password = document.getElementById("cadSenha").value;
  const role = document.getElementById("cadRole").value;
  const transp = role === "transportadora" ? document.getElementById("cadTransportadora").value : null;

  const tempClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data, error } = await tempClient.auth.signUp({ email, password });
  if (error || !data.user) {
    alert("Erro ao criar conta: " + (error?.message || "Verifique o e-mail."));
    return;
  }
  const { error: errPerfil } = await supabaseClient.from("perfis_usuarios").insert({
    id: data.user.id,
    nome_completo: nome,
    email,
    role,
    transportadora_nome: transp
  });
  if (errPerfil) {
    alert("Erro ao vincular perfil: " + errPerfil.message);
    return;
  }

  const fb = document.getElementById("cadFeedback");
  fb.innerText = "Usuario " + nome + " criado com sucesso!";
  fb.classList.remove("hidden");
  document.getElementById("formNovoUsuario").reset();
});

document.getElementById("btnExportarExcel").addEventListener("click", () => {
  const isAdmin = isUsuarioAdmin();
  const transpUser = obterTransportadoraUsuario();
  const dataF = document.getElementById("filtroData")?.value || "";

  const pacsExport = isAdmin
    ? state.pacotes
    : state.pacotes.filter(p => p.transportadora === transpUser && (!dataF || p.data_ocorrencia === dataF));
  const rotasExport = isAdmin
    ? state.rotas
    : state.rotas.filter(r => r.transportadora === transpUser && (!dataF || r.data_leitura === dataF));

  const wb = XLSX.utils.book_new();
  const abaPac = pacsExport.map(p => ({
    Data: p.data_ocorrencia, Rota: p.rota, ID_Pacote: p.id_pacote,
    Motivo: p.motivo, Motorista: p.motorista, Placa: p.placa,
    Transportadora: p.transportadora, Situacao: p.situacao
  }));
  const abaRotas = isAdmin ? rotasExport : rotasExport.map(r => ({
    Data: r.data_leitura, Rota: r.rota, Ciclo: r.ciclo, Transportadora: r.transportadora,
    Motorista: r.motorista, Placa: r.placa, Total_Pacotes: r.total_pacotes,
    Entregues: r.entregues, Pendentes: r.pendentes, Falhas: r.falhas,
    DS_Rota: r.ds_rota, Situacao: r.situacao_operacional
  }));

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaPac), "PACOTES");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaRotas), "ROTAS");

  if (isAdmin) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.historico), "HISTORICO");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.tratativas), "TRATATIVAS");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(state.cobrancas), "COBRANCAS");
  } else {
    const tratExport = state.tratativas.filter(t => t.transportadora === transpUser);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tratExport), "TRATATIVAS");
  }

  const sufixo = isAdmin ? "SRJ15" : transpUser.replace(/\s+/g, "_");
  XLSX.writeFile(wb, "Monitoramento_" + sufixo + "_" + (dataF || obterDataHojeISO()) + ".xlsx");
});

function montarSecaoMotivosReport(pacs) {
  const nl = String.fromCharCode(10);
  const mapa = {};
  pacs.forEach(p => {
    const m = normalizarMotivo(p.motivo);
    if (!mapa[m]) mapa[m] = { total: 0, rev: 0, naoRev: 0 };
    mapa[m].total++;
    if (p.situacao === "Revertido") {
      mapa[m].rev++;
    } else if (p.situacao === "Não Revertido" || p.situacao === "N\u00e3o Revertido") {
      mapa[m].naoRev++;
    }
  });

  const linhasResumo = Object.entries(mapa)
    .sort((a, b) => b[1].total - a[1].total)
    .map(([mot, d]) => {
      const abertos = Math.max(0, d.total - d.rev - d.naoRev);
      return "- " + mot + ": " + d.total + " (" + d.rev + " Rev. | " + d.naoRev + " Não Rev. | " + abertos + " em tratativa)";
    });

  return { linhasResumo, nl };
}

function gerarTextoReportHoraHora() {
  const { rotasFiltradas: rotas, pacotesFiltrados: pacs } = obterDadosFiltrados();
  const m = calcularMetricasConsolidadas(rotas, pacs);
  const transp = isUsuarioAdmin()
    ? document.getElementById("filtroTransportadora").value
    : obterTransportadoraUsuario();
  const ciclo = document.getElementById("filtroCiclo").value;
  const escopo = [transp || "GERAL (todas)", ciclo].filter(Boolean).join(" - ");
  const amb = rotas.filter(r => r.is_ambulancia).length;
  const novas = pacs.filter(x => x.situacao === "Nova falha").length;
  const aguard = pacs.filter(x => x.situacao === "Aguardando retorno").length;
  const trat = pacs.filter(x => x.situacao === "Em tratativa").length;
  const alinh = pacs.filter(x => x.situacao === "Revers\u00e3o alinhada").length;
  const dsReal = m.dsReal.toFixed(2).replace(".", ",");
  const dsPoss = m.dsPossivel.toFixed(2).replace(".", ",");
  const rStem = rotas.filter(r => (r.stem_out_min || 0) > 0);
  const medStem = rStem.length ? Math.round(rStem.reduce((s, r) => s + r.stem_out_min, 0) / rStem.length) : 0;
  const fin = rotas.filter(r => r.situacao_operacional === "Finalizada");
  const finOk = fin.filter(r => (r.orh_min || 0) > 0 && r.orh_min < META_ORH_MIN).length;
  const { linhasResumo } = montarSecaoMotivosReport(pacs);

  const topFalhas = [...rotas].map(r => {
    const pR = pacs.filter(p => p.rota === r.rota);
    const revR = pR.filter(p => p.situacao === "Revertido").length;
    const pendR = pR.filter(p => p.situacao === "Pendente").length;
    const ativosR = pR.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    const falAtivasR = Math.max(Math.max(0, (Number(r.falhas) || 0) - revR - pendR), ativosR);
    return { ...r, falAtivasR };
  }).filter(r => r.falAtivasR > 0)
    .sort((a, b) => (b.falAtivasR - a.falAtivasR) || (b.pendentes - a.pendentes)).slice(0, 5)
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | Falhas: " + r.falAtivasR + " | Pend: " + r.pendentes);

  const emRuaComFalha = rotas.filter(r => r.situacao_operacional !== "Finalizada")
    .map(r => {
      const pR = pacs.filter(p => p.rota === r.rota);
      const revR = pR.filter(p => p.situacao === "Revertido").length;
      const pendR = pR.filter(p => p.situacao === "Pendente").length;
      const ativosR = pR.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
      const falAtivasR = Math.max(Math.max(0, (Number(r.falhas) || 0) - revR - pendR), ativosR);
      return { ...r, falAtivasR };
    })
    .filter(r => r.falAtivasR > 0)
    .sort((a, b) => (b.falAtivasR - a.falAtivasR) || ((b.orh_min || 0) - (a.orh_min || 0)))
    .map((r, i) => (i + 1) + ". " + r.rota + " - " + (r.motorista || "-") + " (" + (r.placa || "-") + ") | ORH: " + formatarMinutosHHMM(r.orh_min) + " | Pend: " + r.pendentes + " | Falhas: " + r.falAtivasR);

  const nl = String.fromCharCode(10);
  const e = (cp) => String.fromCodePoint(cp);
  const out = [
    e(0x1F69A) + " *MONITORAMENTO SRJ15 - " + escopo.toUpperCase() + "*",
    e(0x23F0) + " " + new Date().toLocaleString("pt-BR"), "",
    e(0x1F4CA) + " *Resumo Operacional*",
    "- Rotas: " + rotas.length + " (Ambul\u00e2ncias: " + amb + ")",
    "- DS Real: *" + dsReal + "%* (Meta 98,60%)",
    "- DS Poss\u00edvel: *" + dsPoss + "%* (entregando os " + m.pendentes + " pendentes)",
    "- Entregues: " + m.entreguesEfetivos + " / " + m.baseCalc + " pacotes",
    "- Falhas: " + m.falhasAtivas + " | Pendentes: " + m.pendentes,
    "- Stem Out M\u00e9dio: " + formatarMinutosHHMM(medStem) + " | ORH < 08:40h: " + finOk + "/" + fin.length, "",
    e(0x1F6E0) + " *Status das Tratativas (Insucessos)*",
    "- Nova falha: " + novas + " | Aguardando retorno: " + aguard,
    "- Em tratativa: " + trat + " | Pendente (reentrega): " + m.pendentesPainel + " | Revers\u00e3o alinhada: " + alinh,
    "- Revertidos: *" + m.revertidos + "* | N\u00e3o Revertidos: *" + m.naoRevertidos + "*", "",
    e(0x1F4CB) + " *Motivos de Insucesso (Reversão vs. Tratativa)*",
    linhasResumo.length ? linhasResumo.join(nl) : "Nenhum insucesso registrado.",
    "", e(0x26A0) + " *Rotas para Aten\u00e7\u00e3o (Maior Falha de Entrega)*",
    topFalhas.length ? topFalhas.join(nl) : "Nenhuma rota com falha registrada.",
    "", e(0x1F6A8) + " *Rotas em Andamento com Falha (" + emRuaComFalha.length + ")*",
    emRuaComFalha.length ? emRuaComFalha.join(nl) : "Nenhuma rota em andamento com falha.",
    "", "_Relat\u00f3rio gerado automaticamente pelo Painel SRJ15._"
  ];
  return out.join(nl);
}

function configurarEventosUI() {
  inicializarMultiFiltroSituacao();
  inicializarMultiFiltroMotivo();
  const obsIndiv = document.getElementById("tratObservacoes");
  if (obsIndiv) obsIndiv.removeAttribute("required");

  document.querySelectorAll(".nav-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".nav-tab").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.tab).classList.add("active");
    });
  });
  ["filtroData", "filtroCiclo", "filtroTransportadora", "filtroSituacao", "filtroBusca"]
    .forEach(id => document.getElementById(id)?.addEventListener("input", renderizarTudo));
  document.getElementById("filtroData")?.addEventListener("change", () => {
    if (currentProfile) carregarTodosDados();
  });

  const btnLimpar = document.getElementById("btnLimparFiltros");
  btnLimpar.addEventListener("click", () => {
    document.getElementById("filtroCiclo").value = "";
    if (isUsuarioAdmin()) document.getElementById("filtroTransportadora").value = "";
    document.getElementById("filtroSituacao").value = "";
    filtroSituacoesMulti.clear();
    document.querySelectorAll(".chk-filtro-sit-multi").forEach(c => { c.checked = false; });
    atualizarLabelFiltroSitMulti();
    document.getElementById("filtroBusca").value = "";
    renderizarTudo();
  });

  if (!document.getElementById("btnLimparDia")) {
    const btnDia = document.createElement("button");
    btnDia.id = "btnLimparDia";
    btnDia.type = "button";
    btnDia.className = "btn btn-dark admin-only";
    btnDia.style.cssText = "background:#dc2626;color:#fff;margin-left:6px;";
    btnDia.textContent = "Limpar Dia";
    btnLimpar.insertAdjacentElement("afterend", btnDia);

    btnDia.addEventListener("click", async () => {
      if (!isUsuarioAdmin()) return;
      const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
      const partes = dataAlvo.split("-");
      const dataBR = partes.length === 3 ? (partes[2] + "/" + partes[1] + "/" + partes[0]) : dataAlvo;
      if (!confirm("Apagar TODAS as rotas e pacotes do dia " + dataBR + " no painel?")) return;

      const { error: errRotas } = await supabaseClient.from("rotas").delete().eq("data_leitura", dataAlvo).eq("base", "SRJ15");
      const { error: errPacs } = await supabaseClient.from("pacotes").delete().eq("data_ocorrencia", dataAlvo);
      if (errRotas || errPacs) {
        alert("Erro ao limpar: " + (errRotas?.message || errPacs?.message));
        return;
      }
      await carregarTodosDados();
      alert("Dados do dia " + dataBR + " removidos com sucesso!");
    });
  }

  const refExcel = document.getElementById("btnExportarExcel");
  if (refExcel && !document.getElementById("btnReportHoraHora")) {
    const btnRep = document.createElement("button");
    btnRep.id = "btnReportHoraHora";
    btnRep.type = "button";
    btnRep.className = "btn btn-zap-geral";
    btnRep.innerText = String.fromCodePoint(0x1F4F2) + " Report Hora x Hora";
    btnRep.onclick = async () => {
      const txt = gerarTextoReportHoraHora();
      cobrancaAtualModal = null;
      if (navigator.clipboard) await navigator.clipboard.writeText(txt).catch(() => {});
      document.getElementById("wppModalTitle").innerText = "Report Hora x Hora (Copiado!)";
      document.getElementById("wppTextoGerado").value = txt;
      document.getElementById("modalWhatsapp").classList.remove("hidden");
    };
    refExcel.parentNode.insertBefore(btnRep, refExcel);
  }

  if (refExcel && !document.getElementById("btnFecharDiaPlanilha")) {
    const btnFechar = document.createElement("button");
    btnFechar.type = "button";
    btnFechar.id = "btnFecharDiaPlanilha";
    btnFechar.className = "btn btn-green btn-sm admin-only";
    btnFechar.innerHTML = "📊 Fechar Dia (Planilha)";
    btnFechar.onclick = window.fecharDiaGerarPlanilha;
    refExcel.insertAdjacentElement("afterend", btnFechar);
  }

  document.getElementById("btnColarRotas").addEventListener("click", () => {
    if (!isUsuarioAdmin()) return;
    document.getElementById("modalColarRotas").classList.remove("hidden");
  });
  document.getElementById("btnSyncAgora")?.addEventListener("click", sincronizarBaseTesteCSV);
}

window.abrirModalIncluirPacote = (rotaPreSelecionada) => {
  if (!isUsuarioAdmin()) return;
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
          '<select id="incMotivoSelect" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;"></select>' +
          '<input id="incMotivoCustom" type="text" placeholder="Digite o motivo do insucesso..." class="hidden" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-top:6px;"></div>' +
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

    const selMot = document.getElementById("incMotivoSelect");
    const customInp = document.getElementById("incMotivoCustom");
    selMot.addEventListener("change", () => {
      const isOutro = selMot.selectedOptions[0]?.id === "optMotivoCustom";
      customInp.classList.toggle("hidden", !isOutro);
      if (isOutro) customInp.focus();
    });
    customInp.addEventListener("input", () => {
      const opt = document.getElementById("optMotivoCustom");
      if (opt) opt.value = customInp.value.trim() || "__OUTRO__";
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
      if (!motivo || !MOTIVOS_INSUCESSO_PADRAO.includes(motivo)) {
        alert("Selecione um dos 17 motivos oficiais de insucesso.");
        return;
      }

      const reativarPacoteExistente = async (existente) => {
        const eraTransf = isMotivoTransferido(existente.motivo);
        if (!eraTransf && existente.data_ocorrencia === dataAlvo) {
          alert(
            "Este ID de pacote (" + idPacote + ") ja esta lancado hoje na rota " +
            (existente.rota || "-") + " (" + (existente.transportadora || "-") +
            ") com situacao '" + existente.situacao + "'!"
          );
          return false;
        }

        const { error: errUpd } = await supabaseClient.from("pacotes").update({
          data_ocorrencia: dataAlvo,
          rota,
          ordem: "-",
          motivo,
          motorista,
          placa,
          transportadora,
          situacao: "Nova falha",
          atualizado_em: new Date().toISOString()
        }).eq("id_pacote", idPacote);

        if (errUpd) {
          alert("Erro ao atualizar pacote: " + errUpd.message);
          return false;
        }

        await supabaseClient.from("historico").insert({
          id_pacote: idPacote,
          rota,
          transportadora,
          evento: eraTransf ? "Falha apos transferencia (Manual)" : "Reincidencia incluida manualmente",
          situacao_anterior: eraTransf ? ("Transferred (" + (existente.rota || "-") + ")") : (existente.situacao + " (" + existente.data_ocorrencia + ")"),
          situacao_nova: "Nova falha",
          funcionario_responsavel: currentProfile.nome_completo,
          observacoes: "Nova rota: " + rota + " | Motivo: " + motivo
        });

        fecharModal("modalIncluirPacote");
        await carregarTodosDados();
        alert((eraTransf ? "Pacote transferido (" : "Pacote reincidente (") + idPacote + ") reativado com sucesso na rota " + rota + "!");
        return true;
      };

      const existente = state.pacotes.find(p => p.id_pacote === idPacote);
      if (existente) {
        await reativarPacoteExistente(existente);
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
        if (error.code === "23505") {
          const { data: regBanco } = await supabaseClient.from("pacotes").select("*").eq("id_pacote", idPacote).single();
          if (regBanco) {
            await reativarPacoteExistente(regBanco);
            return;
          }
        }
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

  const selMot = document.getElementById("incMotivoSelect");
  selMot.innerHTML = MOTIVOS_INSUCESSO_PADRAO
    .map(m => '<option value="' + escaparHtml(m) + '">' + escaparHtml(m) + '</option>').join("");
  const customInp = document.getElementById("incMotivoCustom");
  if (customInp) {
    customInp.value = "";
    customInp.classList.add("hidden");
  }

  const dataAlvo = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const rotasDia = state.rotas.filter(r => r.data_leitura === dataAlvo);
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dataAlvo && !isMotivoTransferido(p.motivo));
  const rotasDiaSet = new Set(rotasDia.map(r => r.rota));
  const sel = document.getElementById("incRotaSelect");

  const opcoes = rotasDia.map(r => {
    const pacsR = contarPacotesDaRota(r, pacsDia, rotasDiaSet);
    const revR = pacsR.filter(p => p.situacao === "Revertido").length;
    const pendR = pacsR.filter(p => p.situacao === "Pendente").length;
    const ativosR = pacsR.filter(p => p.situacao !== "Revertido" && p.situacao !== "Pendente").length;
    const falt = Math.max(0, (Number(r.falhas) || 0) - revR - pendR) - ativosR;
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

window.fecharDiaGerarPlanilha = async () => {
  if (!isUsuarioAdmin()) return;
  const escCsv = (valor) => '"' + String(valor ?? "").replace(/\r?\n/g, " ").replace(/"/g, '""') + '"';

  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const rotasDia = state.rotas.filter(r => r.data_leitura === dt);
  const pacsDia = state.pacotes.filter(p => p.data_ocorrencia === dt && !isMotivoTransferido(p.motivo));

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
    const mDia = calcularMetricasConsolidadas(rotasDia, pacsDia);
    const dsRealDia = mDia.dsReal.toFixed(2).replace(".", ",") + "%";

    const cabecalho = [
      "Data", "Ciclo", "Rota", "Transportadora", "Motorista", "Placa",
      "ID Pacote", "Motivo Insucesso", "Situacao Final",
      "Motivo Nao Reversao", "Observacoes Nao Revertido",
      "Entregues Rota", "Pendentes Rota", "Falhas Rota",
      "DS Rota (%)", "DS Real Dia (%)", "Fechado Por", "Fechado Em"
    ];

    const linhas = pacsDia.map(p => {
      const rInfo = rotasDia.find(r => r.rota === p.rota)
        || rotasDia.find(r => (r.is_ambulancia || String(r.rota || "").startsWith("AMB_")) && ((r.placa && r.placa === p.placa) || (r.motorista && r.motorista === p.motorista)))
        || {};
      const ciclo = (String(p.rota || "").match(/_(AM\d*|PM\d*|SD\d*)/i)?.[1] || "-").toUpperCase();
      const dsRotaFmt = rInfo.ds_rota ? String(rInfo.ds_rota).replace(".", ",") + "%" : "-";

      const isNaoRev = p.situacao === "Não Revertido" || p.situacao === "N\u00e3o Revertido";
      let motivoNaoRev = "-";
      let obsNaoRev = "-";

      if (isNaoRev) {
        const tratNaoRev = state.tratativas.find(t =>
          t.id_pacote === p.id_pacote &&
          (t.situacao_solicitada === "Não Revertido" || t.situacao_solicitada === "N\u00e3o Revertido") &&
          t.observacoes_detalhadas
        ) || state.tratativas.find(t => t.id_pacote === p.id_pacote && t.observacoes_detalhadas);

        const histNaoRev = state.historico.find(h =>
          h.id_pacote === p.id_pacote && h.observacoes && h.observacoes !== "-"
        );

        motivoNaoRev = (tratNaoRev?.motivo_nao_reversao || histNaoRev?.justificativa || "-").trim();
        obsNaoRev = (tratNaoRev?.observacoes_detalhadas || histNaoRev?.observacoes || "Sem observacao registrada").trim();
      }

      return [
        dataBR, ciclo, p.rota || "", p.transportadora || rInfo.transportadora || "",
        p.motorista || rInfo.motorista || "", p.placa || rInfo.placa || "",
        String(p.id_pacote || ""), p.motivo || "", p.situacao || "",
        motivoNaoRev, obsNaoRev,
        rInfo.entregues ?? "-", rInfo.pendentes ?? "-", rInfo.falhas ?? "-",
        dsRotaFmt, dsRealDia, currentProfile.nome_completo, agoraBR
      ].map(escCsv).join(",");
    });

    const nomesTransp = Array.from(new Set([
      ...rotasDia.map(r => r.transportadora),
      ...pacsDia.map(p => p.transportadora)
    ])).filter(Boolean).sort();

    const cabecalhoResumoTransp = [
      "Transportadora", "Rotas", "Total Pacotes", "Entregues", "Pendentes",
      "Total Insucessos", "Revertidos", "Nao Revertidos",
      "Em Tratativa / Pendente", "Taxa de Reversao (%)", "DS Real (%)"
    ];

    const linhasResumoTransp = nomesTransp.map(nomeT => {
      const rT = rotasDia.filter(r => r.transportadora === nomeT);
      const pT = pacsDia.filter(p => p.transportadora === nomeT);
      const mT = calcularMetricasConsolidadas(rT, pT);
      const totalInsT = mT.falhasAtivas + mT.revertidos;
      const emTratOutrosT = Math.max(0, mT.falhasAtivas - mT.naoRevertidos);
      const taxaRevT = totalInsT > 0
        ? ((mT.revertidos / totalInsT) * 100).toFixed(1).replace(".", ",") + "%"
        : "0,0%";
      const dsRealT = mT.baseCalc > 0
        ? mT.dsReal.toFixed(2).replace(".", ",") + "%"
        : "-";

      return [
        nomeT, rT.length, mT.baseCalc, mT.entreguesEfetivos, mT.pendentes,
        totalInsT, mT.revertidos, mT.naoRevertidos,
        emTratOutrosT, taxaRevT, dsRealT
      ].map(escCsv).join(",");
    });

    const totalInsGeral = mDia.falhasAtivas + mDia.revertidos;
    const emTratGeral = Math.max(0, mDia.falhasAtivas - mDia.naoRevertidos);
    const taxaRevGeral = totalInsGeral > 0
      ? ((mDia.revertidos / totalInsGeral) * 100).toFixed(1).replace(".", ",") + "%"
      : "0,0%";

    const linhaTotalGeral = [
      "TOTAL GERAL SRJ15", rotasDia.length, mDia.baseCalc, mDia.entreguesEfetivos, mDia.pendentes,
      totalInsGeral, mDia.revertidos, mDia.naoRevertidos,
      emTratGeral, taxaRevGeral, dsRealDia
    ].map(escCsv).join(",");

    const blocoCsv = [
      cabecalho.map(escCsv).join(","),
      ...linhas,
      "",
      "",
      [escCsv("RESUMO CONSOLIDADO POR TRANSPORTADORA - " + dataBR)].join(","),
      cabecalhoResumoTransp.map(escCsv).join(","),
      ...linhasResumoTransp,
      linhaTotalGeral
    ];

    const csvConteudo = "\uFEFF" + blocoCsv.join("\r\n");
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
  const historicoStem = [];

  (rotas || []).forEach(r => {
    const ent = Number(r.entregues) || 0;
    const pend = Number(r.pendentes) || 0;
    const falhas = Number(r.falhas) || 0;
    const stemOut = Number(r.stem_out_min) || 0;
    const minZona = calcularMinutosZona(r);
    const pacH = calcularPacotesPorHora(r);
    const metaOrh = calcularMetaOrh840(r);
    const finalizada = String(r.situacao_operacional || "").toLowerCase() === "finalizada" || pend === 0;
    const jaIniciouEntregas = (ent + falhas) > 0;

    if (stemOut > MAX_STEM_OUT_MIN) {
      historicoStem.push({ ...r, stemOut, finalizada, jaIniciouEntregas });
    }

    if (pacH !== null && minZona >= 15) taxasValidas.push(pacH);

    if (!finalizada && pend > 0) {
      const reg = mapaMov[r.rota];
      let minsParado = reg ? Math.floor((Date.now() - reg.ts) / 60000) : 0;
      const ozh = Number(r.ozh_min) || 0;
      if (!jaIniciouEntregas && ozh >= MINUTOS_INATIVIDADE) {
        minsParado = Math.max(minsParado, ozh);
      }

      const jaIniciou = jaIniciouEntregas || minZona > 0;
      const alertaParada = jaIniciou && minsParado >= MINUTOS_INATIVIDADE;
      const alertaStem = !jaIniciouEntregas && stemOut > MAX_STEM_OUT_MIN;

      if (alertaParada || alertaStem) {
        const gravidade = Math.max(alertaParada ? minsParado : 0, alertaStem ? stemOut : 0);
        inativas.push({ ...r, minsParado, stemOut, alertaParada, alertaStem, gravidade, pacH, minZona });
      }

      const limiarDinamico = (metaOrh.status === "ativa" && metaOrh.valor) ? Math.max(META_PAC_HORA, metaOrh.valor) : META_PAC_HORA;
      if (minZona >= 30 && pacH !== null && pacH < limiarDinamico) {
        baixaPerf.push({ ...r, pacH, minZona, minsParado, metaOrh });
      }
    }
  });

  inativas.sort((a, b) => b.gravidade - a.gravidade);
  baixaPerf.sort((a, b) => a.pacH - b.pacH);
  historicoStem.sort((a, b) => b.stemOut - a.stemOut);

  const mediaGeral = taxasValidas.length > 0
    ? (taxasValidas.reduce((s, v) => s + v, 0) / taxasValidas.length)
    : null;

  return { mediaGeral, qtdMedidas: taxasValidas.length, inativas, baixaPerf, historicoStem };
}

function atualizarCardKpiMedia(analise) {
  let card = document.getElementById("kpiCardMediaPacHora");
  if (!card) {
    const refCard = document.getElementById("kpiNaoRevertidos")?.closest(".kpi-card") || document.querySelector(".kpi-card");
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
    valEl.textContent = analise.mediaGeral !== null ? analise.mediaGeral.toFixed(1).replace(".", ",") + " /h" : "-";
    valEl.style.color = analise.mediaGeral === null ? "#334155" : (analise.mediaGeral >= META_PAC_HORA ? "#16a34a" : "#dc2626");
  }
  if (subEl) {
    subEl.textContent = "Base: " + analise.qtdMedidas + " rota(s) em zona (OZH)";
  }
}

window.copiarAlertaOperacionalWpp = async (tipo, rota) => {
  if (!isUsuarioAdmin()) return;
  const dt = document.getElementById("filtroData")?.value || obterDataHojeISO();
  const { rotasFiltradas } = obterDadosFiltrados();
  const analise = analisarRotasOperacao(rotasFiltradas, dt);
  const r = (tipo === "inativa" ? analise.inativas : analise.baixaPerf).find(x => x.rota === rota);
  if (!r) return;

  const nl = String.fromCharCode(10);
  const ritmo = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
  const metaTxt = r.metaOrh ? r.metaOrh.texto : "5,0 pac/h";
  let msg = "";

  if (tipo === "inativa") {
    const detalhes = [];
    if (r.alertaStem) detalhes.push("Tempo de deslocamento (Stem Out): " + formatarTempoMin(r.stemOut) + " (limite: 1h 30m — ainda sem 1ª entrega)");
    if (r.alertaParada) detalhes.push("Tempo sem evolucao na rota: " + formatarTempoMin(r.minsParado));
    const titulo = r.alertaStem && !r.alertaParada
      ? "ALERTA DE MONITORAMENTO - DESLOCAMENTO ACIMA DE 1H30 SEM INICIO (" + r.transportadora.toUpperCase() + ")"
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
      "ALERTA DE PRODUTIVIDADE - ABAIXO DA META ORH 08:40 (" + r.transportadora.toUpperCase() + ")", "",
      "Rota: " + r.rota,
      "Motorista: " + (r.motorista || "-"),
      "Placa: " + (r.placa || "-"),
      "Ritmo atual: " + ritmo + " (Necessário p/ ORH 08:40: " + metaTxt + ")",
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
  const isAdmin = isUsuarioAdmin();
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

  const colsSpan = isAdmin ? "8" : "7";
  const thAcao = isAdmin ? "<th>Acao</th>" : "";

  const linhasInativas = analise.inativas.map(r => {
    const tags = [];
    if (r.alertaStem) {
      tags.push('<span style="display:inline-block;background:#ffedd5;color:#9a3412;border:1px solid #fb923c;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 0;">Stem Out: ' + formatarTempoMin(r.stemOut) + ' (&gt; 90m s/ 1ª entrega)</span>');
    }
    if (r.alertaParada) {
      tags.push('<span style="display:inline-block;background:#fee2e2;color:#991b1b;border:1px solid #f87171;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;margin:2px 0;">Sem evolucao: ' + formatarTempoMin(r.minsParado) + '</span>');
    }
    const tdAcao = isAdmin
      ? '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'inativa\', \'' + r.rota + '\')">Cobrar WhatsApp</button></td>'
      : '';
    return '<tr>' +
      '<td><strong>' + r.rota + '</strong></td>' +
      '<td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
      '<td>' + tags.join("<br>") + '</td>' +
      '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
      '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
      '<td class="text-red">' + (r.falhas || 0) + '</td>' +
      tdAcao +
    '</tr>';
  }).join("") || '<tr><td colspan="' + colsSpan + '" class="text-muted">Nenhuma rota inativa (30+ min sem atualizacao ou Stem Out &gt; 90 min antes de iniciar) no momento.</td></tr>';

  const linhasBaixaPerf = analise.baixaPerf.map(r => {
    const pacHFmt = r.pacH !== null ? r.pacH.toFixed(1).replace(".", ",") + " pac/h" : "0,0 pac/h";
    const metaOrhTxt = r.metaOrh ? r.metaOrh.texto : "5,0/h";
    const tdAcao = isAdmin
      ? '<td><button type="button" class="btn btn-yellow btn-sm" onclick="copiarAlertaOperacionalWpp(\'perf\', \'' + r.rota + '\')">Alertar WhatsApp</button></td>'
      : '';
    return '<tr>' +
      '<td><strong>' + r.rota + '</strong></td>' +
      '<td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
      '<td><span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:2px 8px;border-radius:999px;font-weight:700;font-size:12px;">' + pacHFmt + '</span>' +
      '<br><small class="text-muted">Meta 08:40: <b style="color:#dc2626;">' + metaOrhTxt + '</b></small></td>' +
      '<td>' + formatarTempoMin(r.minZona) + '</td>' +
      '<td class="text-green"><strong>' + (r.entregues || 0) + '</strong></td>' +
      '<td><strong>' + (r.pendentes || 0) + '</strong></td>' +
      tdAcao +
    '</tr>';
  }).join("") || '<tr><td colspan="' + colsSpan + '" class="text-muted">Todas as rotas ativas estao performando dentro ou acima da meta para fechar no ORH de 08:40h.</td></tr>';

  const linhasHistStem = analise.historicoStem.map(r => {
    const statusBadge = r.finalizada
      ? '<span class="status-pill st-revertido">Finalizada</span>'
      : (r.jaIniciouEntregas
          ? '<span class="status-pill st-tratativa">Em rota (já iniciou)</span>'
          : '<span class="status-pill st-nova">Aguardando 1ª entrega</span>');
    return '<tr>' +
      '<td><strong>' + r.rota + '</strong></td>' +
      '<td>' + r.transportadora + '</td>' +
      '<td>' + (r.motorista || "-") + '<br><small class="text-muted">' + (r.placa || "-") + '</small></td>' +
      '<td><span style="display:inline-block;background:#ffedd5;color:#9a3412;border:1px solid #fb923c;padding:2px 8px;border-radius:999px;font-weight:700;font-size:12px;">' + formatarTempoMin(r.stemOut) + '</span></td>' +
      '<td><small>OZH: <b>' + formatarMinutosHHMM(r.ozh_min) + '</b> | ORH: <b>' + formatarMinutosHHMM(r.orh_min) + '</b></small></td>' +
      '<td><span class="text-green"><b>' + (r.entregues || 0) + '</b></span> / ' + (r.pendentes || 0) + '</td>' +
      '<td>' + statusBadge + '</td>' +
    '</tr>';
  }).join("") || '<tr><td colspan="7" class="text-muted">Nenhuma rota registrou deslocamento (Stem Out) acima de 90 min nesta data.</td></tr>';

  painel.innerHTML =
    '<div class="card" style="margin-bottom:18px;border-left:5px solid #dc2626;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
        '<h3 style="margin:0;color:#991b1b;">1. ROTAS INATIVAS (30+ MIN SEM ATUALIZACAO OU STEM OUT &gt; 90 MIN ANTES DA 1ª ENTREGA)</h3>' +
        '<span class="status-pill st-nova">' + analise.inativas.length + ' rota(s)</span>' +
      '</div>' +
      '<table class="data-table"><thead><tr>' +
        '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Motivo / Tempo</th><th>Entregues</th><th>Pendentes</th><th>Falhas</th>' + thAcao +
      '</tr></thead><tbody>' + linhasInativas + '</tbody></table>' +
    '</div>' +
    '<div class="card" style="margin-bottom:18px;border-left:5px solid #f59e0b;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
        '<h3 style="margin:0;color:#92400e;">2. BAIXA PERFORMANCE (ABAIXO DE 5,0 PAC/H OU DA META ORH 08:40H)</h3>' +
        '<span class="status-pill st-aguardando">' + analise.baixaPerf.length + ' rota(s)</span>' +
      '</div>' +
      '<table class="data-table"><thead><tr>' +
        '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Ritmo / Meta 08:40</th><th>Tempo Zona (OZH)</th><th>Entregues</th><th>Pendentes</th>' + thAcao +
      '</tr></thead><tbody>' + linhasBaixaPerf + '</tbody></table>' +
    '</div>' +
    '<div class="card" style="border-left:5px solid #64748b;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
        '<h3 style="margin:0;color:#334155;">3. HISTÓRICO DE DESLOCAMENTO &gt; 90 MIN (ROTAS DO DIA)</h3>' +
        '<span class="status-pill st-tratativa">' + analise.historicoStem.length + ' rota(s)</span>' +
      '</div>' +
      '<table class="data-table"><thead><tr>' +
        '<th>Rota</th><th>Transportadora</th><th>Motorista / Placa</th><th>Stem Out</th><th>Tempos (OZH / ORH)</th><th>Entregues / Pend.</th><th>Situação</th>' +
      '</tr></thead><tbody>' + linhasHistStem + '</tbody></table>' +
    '</div>';
}

setInterval(() => {
  if (!currentProfile || !state?.rotas) return;
  renderizarPainelAlertas();
}, 15000);

window.toggleDetalhesRota = (id, rotaCodigo) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle("hidden");
  if (rotaCodigo) {
    if (el.classList.contains("hidden")) rotasExpandidas.delete(rotaCodigo);
    else rotasExpandidas.add(rotaCodigo);
  }
};
window.fecharModal = (id) => {
  document.getElementById(id)?.classList.add("hidden");
  if (syncPendenteAposModal && !temModalAberto()) {
    syncPendenteAposModal = false;
    carregarTodosDados();
  }
};
window.focarTransportadora = (nome) => {
  if (!isUsuarioAdmin()) return;
  document.getElementById("filtroTransportadora").value = nome;
  renderizarTudo();
};

function renderBadgeSituacao(sit) {
  if (sit === "Pendente") {
    return '<span class="status-pill" style="background:#e0f2fe;color:#0369a1;border:1px solid #7dd3fc;">Pendente</span>';
  }
  const m = {
    "Nova falha": "st-nova",
    "Aguardando retorno": "st-aguardando",
    "Em tratativa": "st-tratativa",
    "Reversão alinhada": "st-alinhada",
    "Revertido": "st-revertido",
    "Não Revertido": "st-naorevertido"
  };
  return '<span class="status-pill ' + (m[sit] || "st-nova") + '">' + sit + '</span>';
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
  if (k.includes("deluna") || /^del(u(n)?)?(\.\.\.|\u2026)$/.test(k)) return "Deluna";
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
