const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../dti_web/static/method-pipelines.js"), "utf8");
const map = vm.runInNewContext(source + "\nDtaMethodMap");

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
    for (const focus of ["all",...map.routes]) {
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
