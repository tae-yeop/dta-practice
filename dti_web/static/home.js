"use strict";

const currentProject = new URLSearchParams(location.search).get("project");
const destination = /^(?:[0-9a-f]{32}|legacy)$/.test(currentProject) ? "/projects/" + currentProject : "/";
for (const anchor of document.querySelectorAll('a[href^="/static/workbench.html"]')) {
  const link = new URL(anchor.href);
  anchor.href = destination + link.search + link.hash;
}
if (/^#method-[a-z0-9-]+$/i.test(location.hash)) location.replace(destination + location.hash);
try {
  if (sessionStorage.getItem("dti-home-seen")) document.documentElement.classList.add("returning");
  sessionStorage.setItem("dti-home-seen", "1");
} catch { /* The entrance also works without browser storage. */ }

const specimen = document.querySelector(".specimen");
const controls = specimen.querySelector(".views");
controls.hidden = false;
for (const button of controls.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    const surface = button.dataset.view === "surface";
    specimen.classList.toggle("show-surface", surface);
    for (const control of controls.querySelectorAll("button")) {
      control.setAttribute("aria-pressed", String(control === button));
    }
    specimen.querySelector(".ribbon").setAttribute("aria-hidden", String(surface));
    specimen.querySelector(".surface").setAttribute("aria-hidden", String(!surface));
  });
}

const motion = matchMedia("(prefers-reduced-motion: no-preference)");
const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
const stage = specimen.querySelector(".art-stage");
stage.addEventListener("pointermove", event => {
  if (!motion.matches || !finePointer.matches) return;
  const box = stage.getBoundingClientRect();
  stage.style.setProperty("--dx", ((event.clientX - box.left) / box.width - .5) * 13 + "px");
  stage.style.setProperty("--dy", ((event.clientY - box.top) / box.height - .5) * 9 + "px");
});
stage.addEventListener("pointerleave", () => {
  stage.style.removeProperty("--dx");
  stage.style.removeProperty("--dy");
});

if ("IntersectionObserver" in window) {
  const reveal = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      reveal.unobserve(target);
      if (motion.matches) target.animate([
        {opacity:.3, transform:"translateY(16px)"}, {opacity:1, transform:"translateY(0)"}
      ], {duration:520, easing:"cubic-bezier(.16,1,.3,1)"});
    }
  }, {threshold:.18});
  document.querySelectorAll(".sample").forEach(sample => reveal.observe(sample));
}
