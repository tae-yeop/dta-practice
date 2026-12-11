"use strict";

// Each surface reuses its WebGL context across profiles and tab changes.
let moleculeLibrary;
const moleculeSurfaces = new WeakMap();
function loadMoleculeLibrary() {
  if (!moleculeLibrary) moleculeLibrary = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/static/vendor/3dmol-2.5.5/3Dmol-min.js";
    script.onload = () => resolve(window.$3Dmol);
    script.onerror = () => { moleculeLibrary = null; reject(new Error("3D 뷰어 로드 실패")); };
    document.head.append(script);
  });
  return moleculeLibrary;
}

function profileButton(label, action) {
  const button = element("button", label, "profile-control");
  button.type = "button"; button.addEventListener("click", action);
  return button;
}

function profileLink(label, href, download) {
  const link = element("a", label, "download");
  link.href = href;
  if (download) link.download = download;
  else { link.target = "_blank"; link.rel = "noopener noreferrer"; }
  return link;
}

function profileFacts(entries) {
  const facts = element("dl", undefined, "profile-facts");
  for (const [label, value] of entries) {
    if (value == null) continue;
    const row = element("div");
    row.append(element("dt", label), element("dd", String(value)));
    facts.append(row);
  }
  return facts;
}

function depiction(png) {
  const img = element("img");
  img.className = "compound-depiction"; img.alt = "입력 SMILES에서 그린 화합물의 2D 구조식";
  img.src = "data:image/png;base64," + png;
  return img;
}

function structureFigure(spec) {
  const figure = element("figure", undefined, "structure-figure");
  const stage = element("div", undefined, "structure-stage");
  const caption = element("figcaption", spec.caption);
  figure.append(stage, caption);
  const controls = element("div", undefined, "structure-controls");
  let drawToken = 0;
  function draw2d() {
    ++drawToken;
    stage.replaceChildren(depiction(spec.png));
    stage.removeAttribute("role"); stage.removeAttribute("aria-label");
    caption.textContent = "입력 SMILES의 2D 구조식";
    controls.replaceChildren(profileButton("3D 형태 보기", draw3d));
  }
  async function draw3d() {
    if (!stage.isConnected) return;
    const token = ++drawToken;
    stage.replaceChildren(element("span", "좌표를 불러오는 중…"));
    caption.textContent = spec.caption;
    controls.replaceChildren();
    if (spec.png) controls.append(profileButton("2D 구조식", draw2d));
    try {
      const [lib, coordinates] = await Promise.all([loadMoleculeLibrary(),
        spec.text || fetch(spec.url).then(r => {
          if (!r.ok) throw new Error("좌표 파일을 읽을 수 없습니다.");
          return r.text();
        })]);
      const dialog = stage.closest("dialog");
      if (token !== drawToken || !stage.isConnected || (dialog && !dialog.open)) return;
      const owner = dialog || stage.closest("#preview-profile");
      let surface = moleculeSurfaces.get(owner);
      if (!surface) {
        const probe = document.createElement("canvas");
        const gl = probe.getContext("webgl2") || probe.getContext("webgl");
        if (!gl) throw new Error("브라우저에서 WebGL을 사용할 수 없습니다. 아래 링크에서 좌표를 저장할 수 있습니다.");
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        const canvas = element("div", undefined, "molecule-canvas");
        stage.replaceChildren(canvas);
        surface = {canvas, viewer: lib.createViewer(canvas, {backgroundColor: "#f5f9f8", antialias: true})};
        moleculeSurfaces.set(owner, surface);
      } else stage.replaceChildren(surface.canvas);
      const viewer = surface.viewer;
      viewer.clear(); viewer.resize();
      const model = viewer.addModel(coordinates, spec.text ? "sdf" : "cif");
      const selection = spec.chain ? {chain: spec.chain, hetflag: false} : {};
      if (!model.selectedAtoms(selection).length) throw new Error("표시할 원자 좌표가 없습니다.");
      if (spec.text) viewer.setStyle({}, {stick: {radius: 0.16}, sphere: {scale: 0.25}});
      else {
        viewer.setStyle({}, {});
        viewer.setStyle(selection, {cartoon: {color: "spectrum"}});
        if (spec.complex) viewer.setStyle({chain: "L"}, {stick: {radius: 0.28, colorscheme: "orangeCarbon"}, sphere: {scale: 0.32}});
      }
      viewer.setView([0, 0, 0, 0, 0, 0, 0, 1]); viewer.zoomTo(selection); viewer.render();
      const initialView = viewer.getView();
      stage.setAttribute("aria-label", spec.caption + " · 드래그하여 회전");
      stage.setAttribute("role", "img");
      controls.append(profileButton("회전", () => { viewer.rotate(30, "y"); viewer.render(); }),
        profileButton("시점 초기화", () => { viewer.setView(initialView); viewer.render(); }));
    } catch (error) {
      if (token !== drawToken || !stage.isConnected) return;
      stage.replaceChildren(spec.png ? depiction(spec.png) : element("p", "3D 미리보기를 열 수 없습니다."));
      caption.textContent = spec.png ? "3D 표시를 사용할 수 없어 2D 구조식을 표시합니다." : (error.message || "아래 링크에서 좌표를 저장할 수 있습니다.");
      controls.replaceChildren(profileButton("다시 열기", draw3d));
    }
  }
  figure.append(controls);
  if (spec.url || spec.text) requestAnimationFrame(draw3d);
  else if (spec.png) { stage.append(depiction(spec.png)); caption.textContent = spec.caption; }
  return figure;
}

function compoundPanel(compound, drug) {
  const panel = element("div", undefined, "profile-columns");
  const details = element("div");
  details.append(element("h3", drug?.name || "입력 화합물"));
  const structures = compound.structures;
  const conformer = structures?.conformer;
  if (structures?.depiction_png || conformer?.sdf) {
    const caption = conformer?.sdf ? "분리된 화합물 · RDKit으로 계산한 3D 형태 한 가지" :
      (conformer?.status === "skipped" ? "2D 구조식 · 3D 미리보기 크기 한도 초과" : "2D 구조식 · 3D 좌표 생성 실패");
    panel.append(structureFigure({text: conformer?.sdf, png: structures.depiction_png, caption}));
  } else if (structures) {
    panel.append(element("p", "이 입력에서 표시할 구조를 생성하지 못했습니다. " +
      (conformer?.reason === "preview_atom_limit" ? "3D 미리보기는 128원자까지 계산합니다." : ""), "field-hint"));
  }
  const rounded = value => Number.isFinite(value) ? Number(value.toFixed(2)) : null;
  details.append(profileFacts([
    ["분자식", compound.formula], ["분자량", rounded(compound.molecular_weight_da) + " Da"],
    ["수소 제외 원자", compound.heavy_atoms], ["형식 전하", compound.formal_charge],
    ["계산 지용성 (logP)", rounded(compound.logp)], ["극성 표면적 (TPSA)", rounded(compound.tpsa_angstrom2) + " Å²"],
    ["수소 결합 공여체 / 수용체", compound.hbond_donors + " / " + compound.hbond_acceptors],
    ["회전 가능 결합 / 고리", compound.rotatable_bonds + " / " + compound.rings],
    ["입체화학 요소", (compound.stereochemistry || []).length + "개"],
    ["분자 골격", compound.murcko_scaffold || "고리 골격 없음"], ["표준화 SMILES", compound.identity_smiles], ["InChIKey", compound.inchikey],
    ["IUPAC 명칭", drug?.iupac_name],
  ]));
  if (drug?.cid) details.append(profileLink("PubChem · CID " + drug.cid, drug.source_url));
  if (conformer?.sdf) details.append(profileLink("3D 좌표 SDF 저장",
    "data:chemical/x-mdl-sdfile;charset=utf-8," + encodeURIComponent(conformer.sdf), "ligand.sdf"));
  if (compound.stereochemistry?.some(s => s.specified !== "Specified")) {
    details.append(element("p", "입력에서 정하지 않은 입체화학은 생성된 3D 형태에서 한 가지 배치로 보일 수 있습니다.", "field-hint"));
  }
  panel.append(details);
  return panel;
}

function profilePocket(profile) {
  const model = profile.models?.Vina || profile.models?.GNINA;
  const check = model?.checks?.find(item => item.rule === "prepared_pocket");
  if (check?.status === "pass") return {label: "도킹 포켓 준비됨", detail: check.observed};
  if (check?.code === "POCKET_NOT_READY") return {label: "도킹 포켓 미등록", detail: check.description};
  if (check?.status === "fail") return {label: "도킹 포켓 검증 실패", detail: check.description};
  return {label: "도킹 포켓 미확인"};
}

function proteinPanel(protein, target, pocket) {
  const panel = element("div", undefined, "profile-columns"), details = element("div");
  const ref = protein.reference_structures?.records?.[0];
  if (ref) {
    const url = "/api/structures/" + encodeURIComponent(ref.pdb_id) + ".cif";
    panel.append(structureFigure({url, chain: ref.chain, caption: "실험 참조 구조 · " + ref.pdb_id + " · 사슬 " + ref.chain}));
    details.append(element("h3", target?.name || "입력 단백질"), profileFacts([
      ["생물종", target?.organism], ["전체 서열", protein.length + " aa"], ["실험 방법", ref.method],
      ["구조 해상도", ref.resolution_angstrom + " Å"], ["입력 서열 커버리지", Math.round(ref.coverage * 100) + "%"],
      ["관측 구간 (UniProt)", ref.observed_regions.map(r => r.unp_start + "–" + r.unp_end).join(", ")],
    ]), element("p", ref.title, "structure-title"), profileLink("PDB · " + ref.pdb_id, ref.source_url),
    profileLink("전체 좌표 CIF 저장", url, ref.pdb_id + ".cif"));
    if (ref.nonpolymer_components?.length) {
      details.append(element("h4", "구조에 기록된 비고분자 성분 · 물 제외"));
      for (const component of ref.nonpolymer_components) {
        const link = profileLink(component.ccd, "https://www.rcsb.org/ligand/" + encodeURIComponent(component.ccd));
        link.title = component.name; link.setAttribute("aria-label", component.ccd + " · " + component.name);
        details.append(link);
      }
    }
  } else {
    details.append(element("h3", target?.name || "입력 단백질"),
      profileFacts([["전체 서열", protein.length + " aa"], ["생물종", target?.organism]]),
      element("p", protein.reference_structures?.status === "failed" ? "실험 구조 목록을 읽을 수 없습니다." :
        "이 프로파일에 저장된 실험 구조 좌표가 없습니다."));
  }
  if (target?.source_url) details.append(profileLink("UniProt · " + target.accession, "https://www.uniprot.org/uniprotkb/" + encodeURIComponent(target.accession)));
  details.append(element("h4", pocket.label));
  if (pocket.detail) details.append(element("p", pocket.detail));
  details.append(element("h4", "아미노산 조성"), element("p", Object.entries(protein.residue_counts || {}).map(([aa, count]) => aa + " " + count).join(" · "), "residue-counts"));
  panel.append(details);
  return panel;
}

function complexPanel(url) {
  const panel = element("div");
  panel.append(structureFigure({url, complex: true, caption: "Boltz-2 예측 복합체 · 단백질과 입력 리간드의 결합 자세"}),
    profileLink("예측 좌표 CIF 저장", url, "boltz2-complex.cif"));
  return panel;
}

function showRunComplex(runId) {
  openModal("예측 복합체", []);
  $("info-modal").classList.add("profile-modal");
  $("modal-body").append(complexPanel(projectRuns + "/" + runId + "/complex.cif"));
}

function lookupNote(report, empty) {
  if (report?.status === "matched") return "";
  return {no_match: empty, failed: "조회에 실패했습니다.", unresolved: "화합물 또는 단백질 식별자를 확인할 수 없습니다.",
    not_queried: "아직 공개 DB를 조회하지 않았습니다."}[report?.status] || "저장된 조회 정보가 없습니다.";
}

function appendLookupStatus(section, report, empty) {
  const message = lookupNote(report, empty);
  if (message) section.append(element("p", message));
  if (report?.refresh_error) section.append(element("p", "최근 갱신에 실패해 이전 조회 결과를 표시합니다.", "lookup-warning"));
  if (report?.reason || report?.cache_error) section.append(element("small", report.cache_error ? "저장 실패 · " + report.cache_error : report.reason));
  if (report?.retrieved_at) section.append(element("small", "조회 " + date(report.retrieved_at), "lookup-time"));
}

function assayRow(record) {
  const row = element("li", undefined, "assay-row");
  const main = element("div"), source = element("div", undefined, "assay-source");
  const detail = record.kind === "quantitative";
  const value = detail ? [record.relation, record.value, record.unit].filter(v => v != null && v !== "").join(" ")
    : record.summary_value_um != null ? record.summary_value_um + " µM" : record.outcome || "값 미기재";
  main.append(element("strong", [record.endpoint, value].filter(Boolean).join(" ")));
  const kind = detail ? "상세표" : record.kind === "summary_measurement" ? "요약값" : "활성 기록";
  main.append(element("span", kind, detail ? "record-kind detailed" : "record-kind"));
  if (record.assay) main.append(element("p", record.assay));
  const context = {species_supported:"실험 생물종 일치", accession_only:"표적 식별자 일치",
    variant_mentioned:"변이 단백질 포함 여부 확인 필요", organism_requires_review:"실험 생물종 확인 필요"}[record.target_context];
  const notes = [context, (!record.relation && (detail || record.kind === "summary_measurement")) ? "등호·부등호 미확인" : null,
    record.construct === "verified" ? "실험 구성체 확인" : null, record.validity_comment].filter(Boolean);
  if (notes.length) main.append(element("small", notes.join(" · ")));
  if (record.aid) source.append(profileLink("AID " + record.aid + " ↗", "https://pubchem.ncbi.nlm.nih.gov/bioassay/" + encodeURIComponent(record.aid)));
  if (record.source_url) source.append(profileLink("원자료 CSV", record.source_url));
  row.append(main, source);
  return row;
}

function assayBrowser(records) {
  const section = element("section", undefined, "assay-browser");
  const toolbar = element("div", undefined, "assay-toolbar"), filters = element("div", undefined, "assay-filters");
  function select(label, options) {
    const wrapper = element("label", label), control = element("select");
    for (const [value, name] of options) control.add(new Option(name, value));
    wrapper.append(control); filters.append(wrapper); return control;
  }
  const endpointNames = {Kd:"Kd · 결합 해리 상수", Ki:"Ki · 억제 상수", IC50:"IC50 · 반수 억제 농도", EC50:"EC50 · 반수 유효 농도"};
  const endpoints = [...new Set(records.map(r => r.endpoint || ""))].sort();
  const endpoint = select("측정 지표", [["all","모든 지표"], ...endpoints.map(e => [e, endpointNames[e] || e || "지표 미기재"])]);
  const scope = select("기록 유형", [["all","전체 기록"],["detail","상세표의 측정값"],["summary","요약·활성 기록"]]);
  toolbar.append(element("h3", "실험별 측정값"), filters);
  const list = element("ul", undefined, "assay-list"), page = element("div", undefined, "assay-pages");
  const count = element("span"); count.setAttribute("role","status");
  const previous = profileButton("이전", () => { start -= size; draw(); });
  const next = profileButton("다음", () => { start += size; draw(); });
  page.append(count, previous, next);
  const sorted = [...records].sort((a,b) => Number(b.kind === "quantitative") - Number(a.kind === "quantitative"));
  const size = 4;
  let start = 0;
  function draw() {
    const rows = sorted.filter(r => (endpoint.value === "all" || (r.endpoint || "") === endpoint.value)
      && (scope.value === "all" || (r.kind === "quantitative") === (scope.value === "detail")));
    list.replaceChildren(...rows.slice(start, start + size).map(assayRow));
    count.textContent = rows.length ? "총 " + rows.length + "건 중 " + (start + 1) + "–" + Math.min(start + size,rows.length) + "건" : "선택한 조건에 해당하는 기록이 없습니다.";
    previous.disabled = start === 0; next.disabled = start + size >= rows.length;
    previous.hidden = next.hidden = rows.length <= size;
  }
  filters.addEventListener("change", () => { start = 0; draw(); });
  section.append(toolbar, list, page);
  if (records.every(r => r.construct === "not_verified"))
    section.append(element("small", "실험에 사용한 단백질의 변이·절단 여부는 확인되지 않았습니다."));
  draw();
  return section;
}

function evidencePanel(profile, refreshPublic) {
  const panel = element("div", undefined, "pair-research");
  if (profile.evidence_policy === "blind") {
    panel.append(element("p", "블라인드 실행에서는 이 입력 쌍의 실험값과 문헌을 조회하지 않습니다."));
    return panel;
  }
  const evidence = profile.public_evidence || {}, assays = evidence.assays, structures = evidence.structures;
  const records = assays?.records || [];
  const heading = element("div", undefined, "research-heading");
  const drug = profile.catalog?.compound?.matches?.[0], target = profile.catalog?.protein?.matches?.[0];
  heading.append(element("h3", [drug?.name || "입력 화합물", target?.name?.split(" / ")[0] || "입력 단백질"].join(" × ")));
  if (refreshPublic) {
    const refresh = profileButton(assays?.retrieved_at || structures?.retrieved_at ? "공개 DB 다시 조회" : "공개 DB 조회", async () => {
      refresh.disabled = true; refresh.textContent = "조회 중…";
      await refreshPublic();
      if (refresh.isConnected) { refresh.disabled = false; refresh.textContent = "공개 DB 다시 조회"; }
    });
    heading.append(refresh);
  }
  const overview = element("div", undefined, "research-overview");
  const counts = element("section"), structure = element("section");
  counts.append(element("h4", "PubChem에서 찾은 실험"));
  if (assays?.status === "matched") {
    const kd = records.filter(r => r.endpoint === "Kd");
    const kdDetailed = kd.filter(r => r.kind === "quantitative").length;
    const kdSummary = kd.filter(r => r.kind === "summary_measurement").length;
    const facts = [["일치한 실험", assays.matched_assays], ["조회한 상세표", assays.reviewed_assays],
      ["상세표의 Kd 값", kdDetailed]];
    const grid = element("dl", undefined, "research-counts");
    for (const [label, n] of facts) {
      const cell = element("div"); cell.append(element("dt", label), element("dd", n == null ? "미기록" : n + "건")); grid.append(cell);
    }
    counts.append(grid);
    if (kdSummary) counts.append(element("p", "요약에만 표시된 Kd(결합 해리 상수) " + kdSummary + "건", "kd-summary"));
  }
  appendLookupStatus(counts, assays, "조회 범위에서 이 쌍의 실험을 찾지 못했습니다.");
  structure.append(element("h4", "결합 구조와 문헌"));
  const pairs = profile.catalog?.pair?.matches || [];
  for (const pair of pairs) {
    const pdb = pair.evidence_url?.match(/^https:\/\/(?:www1?\.)?rcsb\.org\/structure\/([a-z\d]{4})\/?$/i);
    if (pair.evidence_url) structure.append(profileLink(pdb ? "예시에 연결된 구조 · PDB " + pdb[1] + " ↗" : "예시에 연결된 문헌·DB ↗", pair.evidence_url));
    else if (pair.note) structure.append(element("p", pair.note));
  }
  for (const r of structures?.records || [])
    structure.append(profileLink("접촉 구조 · PDB " + r.pdb_id + " · 사슬 " + r.chain + " · " + r.ccd, r.source_url));
  appendLookupStatus(structure, structures, "동일 화합물 자동 검색에서 일치하는 구조를 찾지 못했습니다.");
  overview.append(counts, structure); panel.append(heading, overview);
  if (records.length) panel.append(assayBrowser(records));
  const labels = {protein_family_domains_isoforms:"단백질 주석", structures_pockets_ligands:"구조·포켓 주석",
    experimental_assays_exact_pair:"같은 입력 쌍의 측정값", experimental_assays_similar_pairs:"유사한 쌍의 측정값"};
  const states = {unpublished:"비공개", failed:"조회 실패", no_match:"일치하는 기록 없음"};
  for (const [key, report] of Object.entries(profile.enrichment || {})) {
    if (!report.records?.length && !states[report.status]) continue;
    panel.append(element("h4", "로컬 자료 · " + (labels[key] || key)));
    if (states[report.status]) panel.append(element("p", states[report.status]));
    for (const record of report.records || []) {
      panel.append(element("strong", record.reference_id),
        profileFacts(Object.entries(record).filter(([k]) => !["pair_id","sequence_sha256","reference_id"].includes(k))
          .map(([k,v]) => [k, typeof v === "object" ? JSON.stringify(v) : v])));
    }
    if (report.source) panel.append(element("small", report.source));
  }
  return panel;
}

function profileSections(profile, complexUrl, refreshPublic) {
  const drug = profile.catalog?.compound?.matches?.[0], target = profile.catalog?.protein?.matches?.[0];
  const views = [];
  if (Object.keys(profile.models || {}).length) views.push(["models", "모델별 입력 조건", () => {
    const panel = element("div");
    panel.append(...profileModelNodes(profile));
    return panel;
  }]);
  if (profile.protein) views.push(["protein", "표적 구조와 도킹 포켓", () => proteinPanel(profile.protein, target, profilePocket(profile))]);
  if (profile.public_evidence || profile.enrichment || profile.catalog || profile.models)
    views.push(["evidence", "실험값과 결합 구조", () => evidencePanel(profile, refreshPublic)]);
  if (profile.compound) views.push(["compound", "리간드 3D와 분자 특성", () => compoundPanel(profile.compound, drug)]);
  if (complexUrl) views.push(["complex", "예측 복합체", () => complexPanel(complexUrl)]);
  return views;
}

function renderInputProfile(body, profile, complexUrl) {
  body.replaceChildren();
  for (const error of profile.errors || (profile.error ? [profile.error] : [])) {
    body.append(element("p", (error.field === "smiles" ? "화합물 · " : error.field === "protein_sequence" ? "단백질 · " : "") +
      (fixes[error.code]?.[0] || error.message)));
  }
  const views = profileSections(profile, complexUrl);
  if (views.length) {
    const bar = element("div", undefined, "profile-tabs"), content = element("div", undefined, "profile-content");
    bar.setAttribute("role", "tablist"); bar.setAttribute("aria-label", "입력 프로파일 항목");
    const prefix = "profile";
    content.id = prefix + "-content"; content.setAttribute("role", "tabpanel");
    function select(index) {
      for (const [i, button] of [...bar.children].entries()) {
        button.setAttribute("aria-selected", String(i === index)); button.tabIndex = i === index ? 0 : -1;
      }
      content.setAttribute("aria-labelledby", bar.children[index].id);
      const [, , makePanel] = views[index];
      content.replaceChildren(makePanel());
    }
    views.forEach(([view, label], i) => {
      const tab = profileButton(label, () => select(i)); tab.id = prefix + "-tab-" + i;
      tab.dataset.view = view;
      tab.setAttribute("role", "tab"); tab.setAttribute("aria-controls", content.id);
      tab.addEventListener("keydown", event => {
        const next = {ArrowRight: (i + 1) % views.length, ArrowLeft: (i + views.length - 1) % views.length,
          Home: 0, End: views.length - 1}[event.key];
        if (next != null) { event.preventDefault(); select(next); bar.children[next].focus(); }
      });
      bar.append(tab);
    });
    body.append(bar, content); select(Math.max(0, views.findIndex(([key]) => key === "compound")));
  }
  if (profile.schema_version === "1.0" && profile.original) {
    body.append(profileButton("이전 입력으로 최신 프로파일 열기", () => showProfile("/api/profile", {method: "POST",
      headers: {"Content-Type": "application/json"}, body: JSON.stringify(profile.original)}, complexUrl)));
  }
}
