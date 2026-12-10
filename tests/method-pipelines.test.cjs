const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../dti_web/static/method-pipelines.js"), "utf8");
const map = vm.runInNewContext(source + "\nDtaMethodMap");

test("purpose views separate evidence-only exits from one-model predictions", () => {
  const expected = {
    measurements:["routeEnd"],
    ranking:["noCandidate","A","B"],
    interaction:["noCandidate","pairScore"],
    pose:["routeEnd","F"],
    ic50_prediction:["noCandidate","F"],
    docking:["noCandidate","E1"],
    structure_dta:["noCandidate","D"]
  };
  assert.deepEqual(Object.keys(map.purposes).sort(),Object.keys(expected).sort());
  for (const [purpose, choices] of Object.entries(expected)) {
    const {edges} = map.layout(purpose,false);
    const next = id => Array.from(edges.filter(e => e.from === id),e => e.to).sort();
    if (purpose === "measurements") {
      assert.deepEqual(next("profile"),["database","router"]);
      assert.deepEqual(next("database"),["router"]);
      assert.deepEqual(next("router"),["routeEnd"]);
      assert.deepEqual(next("routeEnd"),[]);
      continue;
    }
    const [stop, ...models] = choices;
    assert.deepEqual(next("profile"),["router"]);
    assert.deepEqual(next("router"),[stop,"workers"].sort());
    assert.deepEqual(next(stop),[]);
    assert.deepEqual(next("workers"),models.sort());
    for (const model of models) assert.deepEqual(next(model),["collector"]);
    assert.deepEqual(next("history"),purpose === "docking" ? ["G"] : []);
  }
});

test("each catalogue method has an accountable design agent and a selection criterion", () => {
  const owners = new Set(Object.values(map.agents));
  assert.equal(owners.size,2);
  for (const [id, mod] of Object.entries(map.modules)) {
    assert.ok(owners.has(mod.owner),id);
    if (map.routes.includes(id)) assert.ok(map.criteria[id],id);
  }
  for (const owner of owners) assert.ok(map.routes.some(id => map.modules[id].owner === owner));
});

test("a focused route only shows paths passing through the selected method", () => {
  for (const focus of map.routes) {
    const {edges} = map.layout(focus, false);
    function visit(id, passed) {
      if (id === "conclusion") {
        assert.ok(passed, "Unrelated shortcut in " + focus);
        return;
      }
      const outgoing = edges.filter(edge => edge.from === id);
      assert.ok(outgoing.length, "Dead end at " + id);
      for (const edge of outgoing) visit(edge.to, passed || edge.to === focus);
    }
    visit("input", false);
  }
});

test("both orientations route orthogonal arrows forward and around module interiors", () => {
  for (const horizontal of [false,true]) {
    for (const focus of ["all",...map.routes,...Object.keys(map.purposes)]) {
      const {boxes,edges} = map.layout(focus,horizontal);
      for (const edge of edges) {
        const axis = horizontal ? "x" : "y";
        assert.ok(boxes[edge.to][axis] > boxes[edge.from][axis]);
        const points = edge.points.split(" ").map(point => point.split(",").map(Number));
        for (let i = 1; i < points.length; i++) {
          const [ax,ay] = points[i-1], [bx,by] = points[i];
          assert.ok(ax === bx || ay === by, "Diagonal arrow from " + edge.from);
          for (const [id,box] of Object.entries(boxes)) {
            const inside = Math.max(ax,bx) > box.x+.1 && Math.min(ax,bx) < box.x+box.w-.1 &&
              Math.max(ay,by) > box.y+.1 && Math.min(ay,by) < box.y+64-.1;
            assert.ok(!inside, focus + ": " + edge.from + " → " + edge.to + " intersects " + id);
          }
        }
      }
    }
  }
});
