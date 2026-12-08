"use strict";

const filter = document.getElementById("script-filter");
const scripts = document.querySelectorAll("#scripts [data-tags]");

function filterScripts() {
  for (const script of scripts) {
    script.hidden = filter.value !== "" && !script.dataset.tags.split(" ").includes(filter.value);
  }
}

filter.addEventListener("change", filterScripts);
filterScripts();
document.getElementById("filters").hidden = false;
