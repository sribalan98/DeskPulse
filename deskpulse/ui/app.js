// language: JavaScript (ES2022), file: deskpulse/ui/app.js, target: Edge WebView2
(() => {
  const URL_RE = /https?:\/\/[^\s<>"')\]}]+/g;
  const SLIDE_SPEEDS = [2000, 4000, 7000, 15000];

  const state = {
    config: {
      alpha: 0.96,
      topmost: true,
      theme: "dark",
      slide_interval_ms: 4000,
      slide_shuffle: false,
    },
    notebook: null,
    loadError: null,
    canAutosave: true,
    saveTimer: null,
    activeBlockIndex: 0,
    activeSlideIndex: 0,
    autoPlay: false,
    autoPlayTimer: null,
    progressRaf: null,
    slideTickStart: 0,
    lightboxItems: [],
    lightboxIndex: 0,
    lightboxAuto: false,
    lightboxTimer: null,
    remSound: true,
    renameTargetId: null,
  };

  const $ = (id) => document.getElementById(id);

  function api() {
    return window.pywebview && window.pywebview.api;
  }

  function setStatus(text, isError = false) {
    const el = $("statusText");
    el.textContent = text;
    el.style.color = isError ? "var(--coral)" : "";
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toLocalDateStr(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function toLocalTimeStr(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function toLocalIso(d) {
    return `${toLocalDateStr(d)}T${toLocalTimeStr(d)}:${pad2(d.getSeconds())}`;
  }

  function formatBytes(bytes) {
    let val = Math.max(0, Number(bytes) || 0);
    for (const unit of ["B", "KB", "MB", "GB"]) {
      if (val < 1024 || unit === "GB") {
        return unit === "B" ? `${Math.round(val)} B` : `${val.toFixed(1)} ${unit}`;
      }
      val /= 1024;
    }
    return `${bytes} B`;
  }

  function assetUrl(relPath) {
    return `/assets/${String(relPath || "").replace(/^\/+/, "")}`;
  }

  function uid(prefix = "id") {
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  }

  // ---------- Dialog Light-Dismiss & Top-Layer Exit Fallback ----------
  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
  }

  async function closeTopLayer(dialog) {
    if (!dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      dialog.removeAttribute("data-closing");
    }
    dialog.close();
  }

  function setupDialog(dialog, onClosed) {
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) closeTopLayer(dialog);
      });
    }
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeTopLayer(dialog);
    });
    dialog.addEventListener("close", () => {
      if (onClosed) onClosed();
    });
  }

  // ---------- Theme, Window Controls & Save Scheduling ----------
  function applyTheme(theme) {
    const mode = theme === "light" ? "light" : "dark";
    state.config.theme = mode;
    document.documentElement.dataset.theme = mode;
    $("btnTheme").textContent = mode === "dark" ? "🌙" : "☀️";
  }

  function applyWindowVisuals() {
    $("btnPin").setAttribute("aria-pressed", String(Boolean(state.config.topmost)));
    $("alphaLabel").textContent = `${Math.round((state.config.alpha || 0.96) * 100)}%`;
    applyTheme(state.config.theme);
  }

  function scheduleSave() {
    if (!state.canAutosave) {
      setStatus("Unsaved — Ctrl+S to overwrite", true);
      return;
    }
    setStatus("Saving…");
    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => saveNow(false), 350);
  }

  async function saveNow(force = false) {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    if (!state.canAutosave && !force) return;
    if (!api() || !state.notebook) return;
    const res = await api().save_notebook(state.notebook);
    if (res && res.ok) {
      state.canAutosave = true;
      updateFooterSummary("Saved ✓");
    } else {
      setStatus(`Save failed: ${(res && res.error) || "error"}`, true);
    }
  }

  function activeNote() {
    const notes = state.notebook.notes;
    return notes.find((n) => n.id === state.notebook.active_note_id) || notes[0];
  }

  function updateFooterSummary(prefix = "Saved ✓") {
    if (!state.notebook) return;
    const note = activeNote();
    const text = note.blocks
      .filter((b) => b.type === "text")
      .map((b) => b.value || "")
      .join(" ")
      .trim();
    const words = text ? text.split(/\s+/).length : 0;
    const slidesCount = state.notebook.slides.length;
    const dueOrPending = state.notebook.reminders.filter((r) => !r.completed).length;
    setStatus(`${prefix} · ${words}w · ${slidesCount} slides · ${dueOrPending} rem`);
  }

  // ---------- Mode Tabs ----------
  function switchMode(mode, persist = true) {
    state.notebook.active_tab = mode;
    const tabs = document.querySelectorAll('.segmented [role="tab"]');
    tabs.forEach((tab) => {
      const selected = tab.dataset.mode === mode;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = $(`panel-${tab.dataset.mode}`);
      if (panel) panel.hidden = !selected;
    });

    if (mode === "slides") renderSlides();
    if (mode === "reminders") renderReminders();
    if (persist) scheduleSave();
  }

  // ---------- Notes & Rich Blocks ----------
  function normalizeNoteBlocks(note) {
    if (!Array.isArray(note.blocks) || note.blocks.length === 0) {
      note.blocks = [{ type: "text", value: "" }];
      return;
    }
    const merged = [];
    for (const blk of note.blocks) {
      if (blk.type === "text") {
        if (merged.length && merged[merged.length - 1].type === "text") {
          merged[merged.length - 1].value += blk.value || "";
        } else {
          merged.push({ type: "text", value: blk.value || "" });
        }
      } else {
        merged.push(blk);
      }
    }
    if (merged[merged.length - 1].type !== "text") {
      merged.push({ type: "text", value: "" });
    }
    note.blocks = merged;
  }

  function renderNoteTabs() {
    const list = $("noteTabsList");
    list.innerHTML = "";
    const notes = state.notebook.notes;

    notes.forEach((note, idx) => {
      const isSelected = note.id === state.notebook.active_note_id;
      const tab = document.createElement("div");
      tab.className = "subtab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(isSelected));

      const labelBtn = document.createElement("span");
      labelBtn.textContent = idx === 0 && note.pinned ? `⚡ ${note.title}` : note.title;
      labelBtn.style.cursor = "pointer";
      labelBtn.addEventListener("click", () => {
        state.notebook.active_note_id = note.id;
        renderNoteTabs();
        renderActiveNote();
        scheduleSave();
      });
      labelBtn.addEventListener("dblclick", () => openRenameDialog(note.id));
      tab.appendChild(labelBtn);

      if (!note.pinned && notes.length > 1) {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "subtab-close";
        closeBtn.textContent = "×";
        closeBtn.title = "Close tab";
        closeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          state.notebook.notes = state.notebook.notes.filter((n) => n.id !== note.id);
          if (state.notebook.active_note_id === note.id) {
            state.notebook.active_note_id = state.notebook.notes[0].id;
          }
          renderNoteTabs();
          renderActiveNote();
          scheduleSave();
        });
        tab.appendChild(closeBtn);
      }

      list.appendChild(tab);
      if (isSelected) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
  }

  function autoResizeTextarea(ta) {
    ta.style.height = "auto";
    ta.style.height = `${Math.max(68, ta.scrollHeight)}px`;
  }

  function renderUrlPills(container, text) {
    container.innerHTML = "";
    const matches = [...new Set(String(text || "").match(URL_RE) || [])];
    matches.slice(0, 6).forEach((url) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "url-pill";
      btn.textContent = `🔗 ${url.replace(/^https?:\/\//, "")}`;
      btn.title = url;
      btn.addEventListener("click", () => api()?.open_url(url));
      container.appendChild(btn);
    });
  }

  function renderActiveNote() {
    const wrap = $("noteBlocksWrap");
    wrap.innerHTML = "";
    const note = activeNote();
    normalizeNoteBlocks(note);

    note.blocks.forEach((blk, idx) => {
      if (blk.type === "text") {
        const box = document.createElement("div");
        box.className = "note-text-block";

        const ta = document.createElement("textarea");
        ta.className = "note-textarea";
        ta.dataset.blockIndex = String(idx);
        ta.value = blk.value || "";
        ta.placeholder = idx === 0
          ? "Type quick notes, paste screenshots (Ctrl+V), or drop images/files…"
          : "Continue typing…";

        const pills = document.createElement("div");
        pills.className = "url-pills";
        renderUrlPills(pills, ta.value);

        ta.addEventListener("focus", () => {
          state.activeBlockIndex = idx;
        });

        ta.addEventListener("input", () => {
          blk.value = ta.value;
          note.updated_at = new Date().toISOString();
          autoResizeTextarea(ta);
          renderUrlPills(pills, ta.value);
          scheduleSave();
        });

        ta.addEventListener("keydown", (e) => {
          if (e.ctrlKey && e.key.toLowerCase() === "l") {
            e.preventDefault();
            toggleChecklistInTextarea(ta, blk);
          }
        });

        box.appendChild(ta);
        box.appendChild(pills);
        wrap.appendChild(box);
        requestAnimationFrame(() => autoResizeTextarea(ta));
      } else if (blk.type === "image") {
        const card = document.createElement("div");
        card.className = "media-card";

        const img = document.createElement("img");
        img.src = assetUrl(blk.file);
        img.alt = blk.name || "Note image";
        img.addEventListener("click", () => openLightboxForNoteImage(blk));

        const actions = document.createElement("div");
        actions.className = "media-card-actions";

        const makeAction = (label, title, cls, fn) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `media-mini-btn ${cls || ""}`;
          b.textContent = label;
          b.title = title;
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            fn();
          });
          return b;
        };

        actions.appendChild(makeAction("⛶", "Preview full size", "", () => openLightboxForNoteImage(blk)));
        actions.appendChild(makeAction("📋", "Copy image", "", () => copyImageAsset(blk.file)));
        actions.appendChild(makeAction("🖼+", "Send to Slides", "", () => addBlocksToSlides([blk])));
        actions.appendChild(makeAction("💾", "Save As", "", () => api()?.save_asset_as(blk.file, blk.name || "image.png")));
        actions.appendChild(makeAction("✕", "Remove", "danger", () => removeNoteBlock(idx)));

        card.appendChild(img);
        card.appendChild(actions);
        wrap.appendChild(card);
      } else if (blk.type === "file") {
        const card = document.createElement("div");
        card.className = "file-card";

        const main = document.createElement("div");
        main.className = "file-card-main";
        main.addEventListener("click", () => api()?.open_asset(blk.file));

        const ext = (blk.name || "").split(".").pop();
        const badge = document.createElement("span");
        badge.className = "file-ext-badge";
        badge.textContent = (ext && ext !== blk.name ? ext : "FILE").slice(0, 5);

        const meta = document.createElement("div");
        meta.className = "file-meta";
        const strong = document.createElement("strong");
        strong.textContent = blk.name || "Attachment";
        const sub = document.createElement("span");
        sub.textContent = formatBytes(blk.size);
        meta.appendChild(strong);
        meta.appendChild(sub);

        main.appendChild(badge);
        main.appendChild(meta);

        const btns = document.createElement("div");
        btns.className = "file-card-btns";

        const folderBtn = document.createElement("button");
        folderBtn.type = "button";
        folderBtn.className = "icon-btn";
        folderBtn.textContent = "📂";
        folderBtn.title = "Reveal in Explorer";
        folderBtn.addEventListener("click", () => api()?.reveal_asset(blk.file));

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "icon-btn";
        saveBtn.textContent = "💾";
        saveBtn.title = "Save copy as…";
        saveBtn.addEventListener("click", () => api()?.save_asset_as(blk.file, blk.name));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn danger";
        delBtn.textContent = "✕";
        delBtn.title = "Remove attachment";
        delBtn.addEventListener("click", () => removeNoteBlock(idx));

        btns.appendChild(folderBtn);
        btns.appendChild(saveBtn);
        btns.appendChild(delBtn);

        card.appendChild(main);
        card.appendChild(btns);
        wrap.appendChild(card);
      }
    });
  }

  function removeNoteBlock(index) {
    const note = activeNote();
    note.blocks.splice(index, 1);
    normalizeNoteBlocks(note);
    renderActiveNote();
    scheduleSave();
  }

  function insertBlocksIntoActiveNote(newBlocks) {
    if (!newBlocks || !newBlocks.length) return;
    const note = activeNote();
    normalizeNoteBlocks(note);

    const activeEl = document.activeElement;
    let insertAt = note.blocks.length;
    if (activeEl && activeEl.classList.contains("note-textarea")) {
      const bIdx = Number(activeEl.dataset.blockIndex);
      const blk = note.blocks[bIdx];
      if (blk && blk.type === "text") {
        const pos = activeEl.selectionStart ?? blk.value.length;
        const before = blk.value.slice(0, pos);
        const after = blk.value.slice(pos);
        const replacement = [];
        if (before) replacement.push({ type: "text", value: before });
        replacement.push(...newBlocks);
        replacement.push({ type: "text", value: after });
        note.blocks.splice(bIdx, 1, ...replacement);
        normalizeNoteBlocks(note);
        renderActiveNote();
        scheduleSave();
        return;
      }
    }

    note.blocks.splice(insertAt, 0, ...newBlocks);
    normalizeNoteBlocks(note);
    renderActiveNote();
    scheduleSave();
  }

  function toggleChecklistInTextarea(ta, blk) {
    const pos = ta.selectionStart || 0;
    const val = ta.value;
    const lineStart = val.lastIndexOf("\n", pos - 1) + 1;
    const lineEndIdx = val.indexOf("\n", pos);
    const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
    const line = val.slice(lineStart, lineEnd);

    let updatedLine;
    if (line.startsWith("☐ ")) updatedLine = `☑ ${line.slice(2)}`;
    else if (line.startsWith("☑ ")) updatedLine = line.slice(2);
    else updatedLine = `☐ ${line}`;

    ta.value = val.slice(0, lineStart) + updatedLine + val.slice(lineEnd);
    blk.value = ta.value;
    autoResizeTextarea(ta);
    scheduleSave();
  }

  function openRenameDialog(noteId) {
    const note = state.notebook.notes.find((n) => n.id === noteId);
    if (!note) return;
    state.renameTargetId = noteId;
    $("renameInput").value = note.title || "";
    $("renameDialog").showModal();
    $("renameInput").focus();
    $("renameInput").select();
  }

  // ---------- Multi-Image Slideshow ----------
  function stopAutoPlay() {
    state.autoPlay = false;
    if (state.autoPlayTimer) {
      clearTimeout(state.autoPlayTimer);
      state.autoPlayTimer = null;
    }
    if (state.progressRaf) {
      cancelAnimationFrame(state.progressRaf);
      state.progressRaf = null;
    }
    $("btnAutoPlay").textContent = "▶ Auto Slide";
    $("btnAutoPlay").setAttribute("aria-pressed", "false");
    $("slideProgressTrack").hidden = true;
    $("slideProgressFill").style.width = "0%";
  }

  function scheduleNextSlideTick() {
    if (!state.autoPlay || state.notebook.slides.length <= 1) {
      stopAutoPlay();
      return;
    }
    const interval = state.config.slide_interval_ms || 4000;
    state.slideTickStart = performance.now();
    $("slideProgressTrack").hidden = false;

    const animateProgress = (now) => {
      if (!state.autoPlay) return;
      const pct = Math.min(100, ((now - state.slideTickStart) / interval) * 100);
      $("slideProgressFill").style.width = `${pct}%`;
      if (pct < 100) {
        state.progressRaf = requestAnimationFrame(animateProgress);
      }
    };
    state.progressRaf = requestAnimationFrame(animateProgress);

    state.autoPlayTimer = setTimeout(() => {
      stepSlide(1, true);
      scheduleNextSlideTick();
    }, interval);
  }

  function toggleAutoPlay() {
    if (state.autoPlay) {
      stopAutoPlay();
      return;
    }
    if (state.notebook.slides.length <= 1) {
      setStatus("Load 2+ images to auto-slide");
      return;
    }
    state.autoPlay = true;
    $("btnAutoPlay").textContent = "⏸ Pause";
    $("btnAutoPlay").setAttribute("aria-pressed", "true");
    scheduleNextSlideTick();
  }

  function stepSlide(delta, fromAuto = false) {
    const slides = state.notebook.slides;
    if (!slides.length) return;
    if (fromAuto && state.config.slide_shuffle && slides.length > 1) {
      let nextIdx = state.activeSlideIndex;
      while (nextIdx === state.activeSlideIndex) {
        nextIdx = Math.floor(Math.random() * slides.length);
      }
      state.activeSlideIndex = nextIdx;
    } else {
      state.activeSlideIndex = (state.activeSlideIndex + delta + slides.length) % slides.length;
    }
    const img = $("carouselImg");
    img.classList.add("sliding");
    setTimeout(() => {
      renderSlides();
      img.classList.remove("sliding");
    }, 110);
    if (!fromAuto && state.autoPlay) {
      if (state.autoPlayTimer) clearTimeout(state.autoPlayTimer);
      if (state.progressRaf) cancelAnimationFrame(state.progressRaf);
      scheduleNextSlideTick();
    }
  }

  function renderSlides() {
    const slides = state.notebook.slides;
    const badge = $("slidesBadge");
    badge.textContent = String(slides.length);
    badge.hidden = slides.length === 0;

    if (state.activeSlideIndex >= slides.length) {
      state.activeSlideIndex = Math.max(0, slides.length - 1);
    }

    const empty = $("carouselEmpty");
    const img = $("carouselImg");
    const prevBtn = $("btnSlidePrev");
    const nextBtn = $("btnSlideNext");
    const hud = $("slideHud");

    if (!slides.length) {
      stopAutoPlay();
      empty.hidden = false;
      img.hidden = true;
      prevBtn.hidden = true;
      nextBtn.hidden = true;
      hud.hidden = true;
      $("thumbStrip").innerHTML = "";
      return;
    }

    empty.hidden = true;
    img.hidden = false;
    prevBtn.hidden = slides.length <= 1;
    nextBtn.hidden = slides.length <= 1;
    hud.hidden = false;

    const current = slides[state.activeSlideIndex];
    img.src = assetUrl(current.file);
    img.alt = current.name || "Slide";
    $("slideCounter").textContent = `${state.activeSlideIndex + 1} / ${slides.length}`;
    $("slideName").textContent = current.name || "Image";

    const strip = $("thumbStrip");
    strip.innerHTML = "";
    slides.forEach((s, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `thumb-item${idx === state.activeSlideIndex ? " active" : ""}`;
      btn.title = s.name || `Slide ${idx + 1}`;
      const tImg = document.createElement("img");
      tImg.src = assetUrl(s.file);
      tImg.alt = s.name || `Slide ${idx + 1}`;
      btn.appendChild(tImg);
      btn.addEventListener("click", () => {
        state.activeSlideIndex = idx;
        renderSlides();
        if (state.autoPlay) {
          if (state.autoPlayTimer) clearTimeout(state.autoPlayTimer);
          if (state.progressRaf) cancelAnimationFrame(state.progressRaf);
          scheduleNextSlideTick();
        }
      });
      strip.appendChild(btn);
      if (idx === state.activeSlideIndex) {
        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });

    document.querySelectorAll(".speed-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.ms) === state.config.slide_interval_ms);
    });
    $("btnSlideShuffle").setAttribute("aria-pressed", String(Boolean(state.config.slide_shuffle)));
  }

  function addBlocksToSlides(blocks, switchToSlides = false) {
    const imgBlocks = (blocks || []).filter((b) => b.type === "image");
    if (!imgBlocks.length) {
      setStatus("No image items found", true);
      return;
    }
    const existingFiles = new Set(state.notebook.slides.map((s) => s.file));
    let added = 0;
    const firstNewIdx = state.notebook.slides.length;
    imgBlocks.forEach((b) => {
      if (!existingFiles.has(b.file)) {
        state.notebook.slides.push({
          id: uid("slide"),
          file: b.file,
          name: b.name || "Image",
          width: b.width || 0,
          height: b.height || 0,
        });
        existingFiles.add(b.file);
        added += 1;
      }
    });
    if (added > 0) {
      state.activeSlideIndex = firstNewIdx;
      scheduleSave();
      setStatus(`Added ${added} slide${added > 1 ? "s" : ""} ✓`);
    } else {
      setStatus("Image already in Slides");
    }
    if (switchToSlides) switchMode("slides");
    else renderSlides();
  }

  // ---------- Lightbox Multi-Image Carousel ----------
  function openLightbox(items, startIndex = 0) {
    if (!items || !items.length) return;
    state.lightboxItems = items;
    state.lightboxIndex = Math.max(0, Math.min(startIndex, items.length - 1));
    renderLightbox();
    $("lightboxDialog").showModal();
  }

  function openLightboxForNoteImage(blk) {
    const imgs = activeNote().blocks.filter((b) => b.type === "image");
    const idx = Math.max(0, imgs.findIndex((b) => b.file === blk.file));
    openLightbox(imgs, idx);
  }

  function renderLightbox() {
    const items = state.lightboxItems;
    if (!items.length) return;
    const item = items[state.lightboxIndex];
    $("lightboxTitle").textContent = item.name || "Image Preview";
    $("lightboxCounter").textContent = `${state.lightboxIndex + 1} / ${items.length}`;
    $("lightboxImg").src = assetUrl(item.file);
    $("btnLbPrev").hidden = items.length <= 1;
    $("btnLbNext").hidden = items.length <= 1;
  }

  function stepLightbox(delta) {
    if (state.lightboxItems.length <= 1) return;
    state.lightboxIndex = (state.lightboxIndex + delta + state.lightboxItems.length) % state.lightboxItems.length;
    renderLightbox();
  }

  function stopLightboxAuto() {
    state.lightboxAuto = false;
    if (state.lightboxTimer) {
      clearInterval(state.lightboxTimer);
      state.lightboxTimer = null;
    }
    $("btnLbAuto").textContent = "▶ Auto";
    $("btnLbAuto").setAttribute("aria-pressed", "false");
  }

  function toggleLightboxAuto() {
    if (state.lightboxAuto) {
      stopLightboxAuto();
      return;
    }
    if (state.lightboxItems.length <= 1) return;
    state.lightboxAuto = true;
    $("btnLbAuto").textContent = "⏸ Pause";
    $("btnLbAuto").setAttribute("aria-pressed", "true");
    state.lightboxTimer = setInterval(() => stepLightbox(1), state.config.slide_interval_ms || 4000);
  }

  async function copyImageAsset(relPath) {
    const res = await api()?.copy_image(relPath);
    setStatus(res && res.ok ? "Image copied to clipboard ✓" : "Copy failed", !(res && res.ok));
  }

  // ---------- Reminders Engine ----------
  function setDefaultReminderInputs(minutesAhead = 15) {
    const d = new Date(Date.now() + minutesAhead * 60000);
    $("remDateInput").value = toLocalDateStr(d);
    $("remTimeInput").value = toLocalTimeStr(d);
  }

  function applyReminderPreset(preset) {
    const now = new Date();
    if (preset === "5m") {
      const t = new Date(now.getTime() + 5 * 60000);
      $("remDateInput").value = toLocalDateStr(t);
      $("remTimeInput").value = toLocalTimeStr(t);
    } else if (preset === "15m") {
      const t = new Date(now.getTime() + 15 * 60000);
      $("remDateInput").value = toLocalDateStr(t);
      $("remTimeInput").value = toLocalTimeStr(t);
    } else if (preset === "1h") {
      const t = new Date(now.getTime() + 60 * 60000);
      $("remDateInput").value = toLocalDateStr(t);
      $("remTimeInput").value = toLocalTimeStr(t);
    } else if (preset === "tonight") {
      const t = new Date(now);
      t.setHours(20, 0, 0, 0);
      if (t <= now) t.setDate(t.getDate() + 1);
      $("remDateInput").value = toLocalDateStr(t);
      $("remTimeInput").value = toLocalTimeStr(t);
    } else if (preset === "tomorrow") {
      const t = new Date(now);
      t.setDate(t.getDate() + 1);
      t.setHours(9, 0, 0, 0);
      $("remDateInput").value = toLocalDateStr(t);
      $("remTimeInput").value = toLocalTimeStr(t);
    }
    if (!$("remTitleInput").value.trim()) $("remTitleInput").focus();
  }

  function formatCountdown(dueIso, completed) {
    if (completed) return "Done";
    const due = new Date(dueIso);
    if (Number.isNaN(due.getTime())) return "";
    const diffMs = due.getTime() - Date.now();
    if (diffMs <= 0) {
      const overdueMin = Math.floor(Math.abs(diffMs) / 60000);
      return overdueMin < 1 ? "Due now!" : `Overdue ${overdueMin}m`;
    }
    const totalSec = Math.floor(diffMs / 1000);
    if (totalSec < 60) return `in ${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs < 24) return remMins ? `in ${hrs}h ${remMins}m` : `in ${hrs}h`;
    const days = Math.floor(hrs / 24);
    return `in ${days}d ${hrs % 24}h`;
  }

  function formatReadableDue(dueIso) {
    const d = new Date(dueIso);
    if (Number.isNaN(d.getTime())) return dueIso;
    return d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function completeOrAdvanceReminder(rem) {
    if (rem.repeat === "daily" || rem.repeat === "weekly") {
      const d = new Date(rem.due_at);
      const stepDays = rem.repeat === "daily" ? 1 : 7;
      const now = new Date();
      do {
        d.setDate(d.getDate() + stepDays);
      } while (d <= now);
      rem.due_at = toLocalIso(d);
      rem.notified = false;
      rem.completed = false;
    } else {
      rem.completed = true;
      rem.notified = true;
    }
    renderReminders();
    updateReminderTickAndBanner();
    scheduleSave();
  }

  function snoozeReminder(rem, minutes) {
    const next = new Date(Date.now() + minutes * 60000);
    rem.due_at = toLocalIso(next);
    rem.notified = false;
    rem.completed = false;
    renderReminders();
    updateReminderTickAndBanner();
    scheduleSave();
  }

  function renderReminders() {
    const list = $("remindersList");
    list.innerHTML = "";
    const reminders = [...state.notebook.reminders].sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      return String(a.due_at).localeCompare(String(b.due_at));
    });

    const activeCount = reminders.filter((r) => !r.completed).length;
    const doneCount = reminders.length - activeCount;
    $("remSummary").textContent = activeCount
      ? `${activeCount} active reminder${activeCount > 1 ? "s" : ""}`
      : "No active reminders";
    $("btnClearCompleted").hidden = doneCount === 0;

    if (!reminders.length) {
      const empty = document.createElement("div");
      empty.className = "rem-empty";
      empty.textContent = "Schedule a date & time reminder above to stay on track.";
      list.appendChild(empty);
      return;
    }

    const nowMs = Date.now();
    reminders.forEach((rem) => {
      const isDue = !rem.completed && new Date(rem.due_at).getTime() <= nowMs;
      const card = document.createElement("div");
      card.className = `rem-card${isDue ? " due" : ""}${rem.completed ? " completed" : ""}`;
      card.dataset.remId = rem.id;

      const left = document.createElement("div");
      left.className = "rem-card-left";

      const check = document.createElement("button");
      check.type = "button";
      check.className = "rem-check";
      check.textContent = rem.completed ? "✓" : "";
      check.title = rem.completed ? "Reopen" : "Complete";
      check.addEventListener("click", () => {
        if (rem.completed) {
          rem.completed = false;
          rem.notified = false;
          renderReminders();
          updateReminderTickAndBanner();
          scheduleSave();
        } else {
          completeOrAdvanceReminder(rem);
        }
      });

      const info = document.createElement("div");
      info.className = "rem-info";
      const title = document.createElement("span");
      title.className = "rem-title";
      title.textContent = rem.title;

      const meta = document.createElement("div");
      meta.className = "rem-meta";
      const dtSpan = document.createElement("span");
      dtSpan.textContent = formatReadableDue(rem.due_at);

      const cdSpan = document.createElement("span");
      cdSpan.className = "rem-countdown";
      cdSpan.dataset.countdownFor = rem.id;
      cdSpan.textContent = formatCountdown(rem.due_at, rem.completed);

      meta.appendChild(dtSpan);
      meta.appendChild(cdSpan);
      if (rem.repeat && rem.repeat !== "none") {
        const rep = document.createElement("span");
        rep.textContent = `· ${rem.repeat}`;
        meta.appendChild(rep);
      }

      info.appendChild(title);
      info.appendChild(meta);
      left.appendChild(check);
      left.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "rem-actions";

      if (!rem.completed) {
        const snooze = document.createElement("button");
        snooze.type = "button";
        snooze.className = "chip-btn";
        snooze.textContent = "+10m";
        snooze.title = "Snooze 10 minutes";
        snooze.addEventListener("click", () => snoozeReminder(rem, 10));
        actions.appendChild(snooze);
      }

      const del = document.createElement("button");
      del.type = "button";
      del.className = "icon-btn danger";
      del.textContent = "✕";
      del.title = "Delete reminder";
      del.addEventListener("click", () => {
        state.notebook.reminders = state.notebook.reminders.filter((r) => r.id !== rem.id);
        renderReminders();
        updateReminderTickAndBanner();
        scheduleSave();
      });
      actions.appendChild(del);

      card.appendChild(left);
      card.appendChild(actions);
      list.appendChild(card);
    });
  }

  function updateReminderTickAndBanner() {
    if (!state.notebook) return;
    const nowMs = Date.now();
    let newlyTriggered = false;
    const dueList = [];

    for (const rem of state.notebook.reminders) {
      if (rem.completed) continue;
      const dueMs = new Date(rem.due_at).getTime();
      if (!Number.isNaN(dueMs) && dueMs <= nowMs) {
        dueList.push(rem);
        if (!rem.notified) {
          rem.notified = true;
          newlyTriggered = true;
          if (rem.sound !== false) {
            api()?.play_chime();
          }
        }
      }
    }

    if (newlyTriggered) {
      scheduleSave();
      if (state.notebook.active_tab === "reminders") {
        renderReminders();
      }
    }

    // Update live countdown spans in place without destroying focus
    document.querySelectorAll("[data-countdown-for]").forEach((el) => {
      const rem = state.notebook.reminders.find((r) => r.id === el.dataset.countdownFor);
      if (rem) {
        el.textContent = formatCountdown(rem.due_at, rem.completed);
        const card = el.closest(".rem-card");
        if (card) {
          const due = !rem.completed && new Date(rem.due_at).getTime() <= nowMs;
          card.classList.toggle("due", due);
        }
      }
    });

    const activeCount = state.notebook.reminders.filter((r) => !r.completed).length;
    const badge = $("remBadge");
    badge.textContent = String(dueList.length || activeCount);
    badge.hidden = activeCount === 0;
    badge.classList.toggle("urgent", dueList.length > 0);
    $("brandDot").classList.toggle("alerting", dueList.length > 0);

    const banner = $("alertBanner");
    if (dueList.length > 0) {
      const first = dueList[0];
      banner.hidden = false;
      banner.dataset.remId = first.id;
      $("alertTitle").textContent = first.title;
      $("alertMeta").textContent = dueList.length > 1
        ? `${formatReadableDue(first.due_at)} (+${dueList.length - 1} more due)`
        : formatReadableDue(first.due_at);
    } else {
      banner.hidden = true;
      delete banner.dataset.remId;
    }
  }

  // ---------- Clipboard & Drag-and-Drop ----------
  function handleIncomingMediaBlocks(blocks) {
    if (!blocks || !blocks.length) return;
    if (state.notebook.active_tab === "slides") {
      const imgs = blocks.filter((b) => b.type === "image");
      const files = blocks.filter((b) => b.type === "file");
      if (imgs.length) addBlocksToSlides(imgs, false);
      if (files.length) {
        insertBlocksIntoActiveNote(files);
        setStatus("Attached file to active note ✓");
      }
    } else {
      insertBlocksIntoActiveNote(blocks);
      if (state.notebook.active_tab === "reminders") {
        switchMode("notes");
      }
    }
  }

  window.DeskPulseReceiveDropped = (blocks) => {
    $("dropOverlay").hidden = true;
    handleIncomingMediaBlocks(blocks);
  };

  function setupClipboardAndDrop() {
    document.addEventListener("paste", async (e) => {
      const activeTag = document.activeElement?.tagName;
      const inSmallInput = activeTag === "INPUT" || activeTag === "SELECT";
      if (inSmallInput && state.notebook.active_tab === "reminders") {
        return; // allow normal text paste inside reminder title input
      }

      const dt = e.clipboardData;
      if (dt && dt.items) {
        for (const item of dt.items) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            e.preventDefault();
            const blob = item.getAsFile();
            if (!blob) return;
            const reader = new FileReader();
            reader.onload = async () => {
              const res = await api()?.save_data_url_image(String(reader.result || ""), "clip");
              if (res && res.ok && res.block) handleIncomingMediaBlocks([res.block]);
            };
            reader.readAsDataURL(blob);
            return;
          }
        }
      }

      const plainText = dt ? dt.getData("text/plain") : "";
      const hasFiles = Boolean(dt && dt.files && dt.files.length > 0);
      if (!plainText || hasFiles) {
        const res = await api()?.paste_clipboard_media();
        if (res && res.blocks && res.blocks.length) {
          e.preventDefault();
          handleIncomingMediaBlocks(res.blocks);
        }
      }
    });

    let dragDepth = 0;
    document.addEventListener("dragenter", (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
        dragDepth += 1;
        $("dropOverlay").hidden = false;
        $("dropSubtext").textContent =
          state.notebook.active_tab === "slides"
            ? "Loads dropped images into your Slideshow"
            : "Inserts dropped images or files into your active note";
      }
    });

    document.addEventListener("dragover", (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
        e.preventDefault();
      }
    });

    document.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $("dropOverlay").hidden = true;
    });

    document.addEventListener("drop", () => {
      dragDepth = 0;
      $("dropOverlay").hidden = true;
    });
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    $("btnClose").addEventListener("click", async () => {
      await saveNow(false);
      api()?.close_app();
    });
    $("btnMin").addEventListener("click", () => api()?.minimize_app());
    $("btnPin").addEventListener("click", async () => {
      const next = !state.config.topmost;
      const res = await api()?.set_topmost(next);
      if (res && res.ok) {
        state.config.topmost = res.topmost;
        applyWindowVisuals();
      }
    });

    $("btnAlphaDown").addEventListener("click", async () => {
      const res = await api()?.set_alpha((state.config.alpha || 0.96) - 0.06);
      if (res && res.ok) {
        state.config.alpha = res.alpha;
        applyWindowVisuals();
      }
    });
    $("btnAlphaUp").addEventListener("click", async () => {
      const res = await api()?.set_alpha((state.config.alpha || 0.96) + 0.06);
      if (res && res.ok) {
        state.config.alpha = res.alpha;
        applyWindowVisuals();
      }
    });

    $("btnTheme").addEventListener("click", async () => {
      const next = state.config.theme === "dark" ? "light" : "dark";
      applyTheme(next);
      await api()?.update_config({ theme: next });
    });

    $("btnFolder").addEventListener("click", () => api()?.open_data_folder());

    $("resizeGrip").addEventListener("mousedown", (e) => {
      e.preventDefault();
      api()?.begin_resize("bottomright");
    });

    // Mode tabs with ARIA keyboard roving
    const modeTabs = Array.from(document.querySelectorAll('.segmented [role="tab"]'));
    modeTabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => switchMode(tab.dataset.mode));
      tab.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const nextIdx = (idx + (e.key === "ArrowRight" ? 1 : -1) + modeTabs.length) % modeTabs.length;
        modeTabs[nextIdx].focus();
        switchMode(modeTabs[nextIdx].dataset.mode);
      });
    });

    // Notes actions
    $("btnNewNote").addEventListener("click", () => {
      const n = state.notebook.notes.length + 1;
      const note = {
        id: uid("note"),
        title: `Note ${n}`,
        pinned: false,
        updated_at: new Date().toISOString(),
        blocks: [{ type: "text", value: "" }],
      };
      state.notebook.notes.push(note);
      state.notebook.active_note_id = note.id;
      renderNoteTabs();
      renderActiveNote();
      scheduleSave();
    });

    $("btnAddNoteImage").addEventListener("click", async () => {
      const res = await api()?.pick_files("images");
      if (res && res.blocks) insertBlocksIntoActiveNote(res.blocks);
    });

    $("btnAddNoteFile").addEventListener("click", async () => {
      const res = await api()?.pick_files("all");
      if (res && res.blocks) insertBlocksIntoActiveNote(res.blocks);
    });

    $("btnToggleChecklist").addEventListener("click", () => {
      const activeEl = document.activeElement;
      const targetTa =
        activeEl && activeEl.classList.contains("note-textarea")
          ? activeEl
          : document.querySelector(".note-textarea");
      if (!targetTa) return;
      const bIdx = Number(targetTa.dataset.blockIndex);
      const blk = activeNote().blocks[bIdx];
      if (blk) toggleChecklistInTextarea(targetTa, blk);
      targetTa.focus();
    });

    $("btnCopyNoteText").addEventListener("click", async () => {
      const text = activeNote().blocks
        .filter((b) => b.type === "text")
        .map((b) => b.value || "")
        .join("\n")
        .trim();
      try {
        await navigator.clipboard.writeText(text);
        setStatus("Note text copied ✓");
      } catch {
        setStatus("Clipboard copy failed", true);
      }
    });

    // Slides actions
    const loadSlides = async () => {
      const res = await api()?.pick_files("images");
      if (res && res.blocks && res.blocks.length) {
        addBlocksToSlides(res.blocks, false);
      }
    };
    $("btnAddSlides").addEventListener("click", loadSlides);
    $("btnEmptyLoadSlides").addEventListener("click", loadSlides);
    $("btnImportNoteSlides").addEventListener("click", () => {
      addBlocksToSlides(activeNote().blocks, false);
    });

    $("btnSlidePrev").addEventListener("click", () => stepSlide(-1));
    $("btnSlideNext").addEventListener("click", () => stepSlide(1));
    $("carouselImg").addEventListener("click", () => {
      openLightbox(state.notebook.slides, state.activeSlideIndex);
    });
    $("btnSlideExpand").addEventListener("click", () => {
      openLightbox(state.notebook.slides, state.activeSlideIndex);
    });
    $("btnAutoPlay").addEventListener("click", toggleAutoPlay);

    $("btnSlideShuffle").addEventListener("click", async () => {
      state.config.slide_shuffle = !state.config.slide_shuffle;
      renderSlides();
      await api()?.update_config({ slide_shuffle: state.config.slide_shuffle });
    });

    document.querySelectorAll(".speed-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ms = Number(btn.dataset.ms) || 4000;
        state.config.slide_interval_ms = ms;
        renderSlides();
        await api()?.update_config({ slide_interval_ms: ms });
        if (state.autoPlay) {
          if (state.autoPlayTimer) clearTimeout(state.autoPlayTimer);
          if (state.progressRaf) cancelAnimationFrame(state.progressRaf);
          scheduleNextSlideTick();
        }
      });
    });

    $("btnSlideCopy").addEventListener("click", () => {
      const slide = state.notebook.slides[state.activeSlideIndex];
      if (slide) copyImageAsset(slide.file);
    });

    $("btnSlideDelete").addEventListener("click", () => {
      if (!state.notebook.slides.length) return;
      state.notebook.slides.splice(state.activeSlideIndex, 1);
      if (state.activeSlideIndex >= state.notebook.slides.length) {
        state.activeSlideIndex = Math.max(0, state.notebook.slides.length - 1);
      }
      renderSlides();
      scheduleSave();
    });

    // Reminders actions
    setDefaultReminderInputs(15);
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyReminderPreset(btn.dataset.preset));
    });

    $("btnRemSound").addEventListener("click", () => {
      state.remSound = !state.remSound;
      $("btnRemSound").classList.toggle("active", state.remSound);
      $("btnRemSound").setAttribute("aria-pressed", String(state.remSound));
      $("btnRemSound").textContent = state.remSound ? "🔔" : "🔕";
    });

    $("reminderForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const title = $("remTitleInput").value.trim();
      const dateStr = $("remDateInput").value;
      const timeStr = $("remTimeInput").value;
      if (!title || !dateStr || !timeStr) return;

      const rem = {
        id: uid("rem"),
        title,
        due_at: `${dateStr}T${timeStr.length === 5 ? `${timeStr}:00` : timeStr}`,
        repeat: $("remRepeatInput").value || "none",
        sound: state.remSound,
        completed: false,
        notified: false,
        created_at: new Date().toISOString(),
      };
      state.notebook.reminders.push(rem);
      $("remTitleInput").value = "";
      renderReminders();
      updateReminderTickAndBanner();
      scheduleSave();
    });

    $("btnClearCompleted").addEventListener("click", () => {
      state.notebook.reminders = state.notebook.reminders.filter((r) => !r.completed);
      renderReminders();
      updateReminderTickAndBanner();
      scheduleSave();
    });

    $("btnAlertSnooze5").addEventListener("click", () => {
      const rem = state.notebook.reminders.find((r) => r.id === $("alertBanner").dataset.remId);
      if (rem) snoozeReminder(rem, 5);
    });
    $("btnAlertSnooze15").addEventListener("click", () => {
      const rem = state.notebook.reminders.find((r) => r.id === $("alertBanner").dataset.remId);
      if (rem) snoozeReminder(rem, 15);
    });
    $("btnAlertDone").addEventListener("click", () => {
      const rem = state.notebook.reminders.find((r) => r.id === $("alertBanner").dataset.remId);
      if (rem) completeOrAdvanceReminder(rem);
    });

    // Dialogs
    setupDialog($("lightboxDialog"), stopLightboxAuto);
    $("btnLbClose").addEventListener("click", () => closeTopLayer($("lightboxDialog")));
    $("btnLbPrev").addEventListener("click", () => stepLightbox(-1));
    $("btnLbNext").addEventListener("click", () => stepLightbox(1));
    $("btnLbAuto").addEventListener("click", toggleLightboxAuto);
    $("btnLbCopy").addEventListener("click", () => {
      const item = state.lightboxItems[state.lightboxIndex];
      if (item) copyImageAsset(item.file);
    });
    $("btnLbSave").addEventListener("click", () => {
      const item = state.lightboxItems[state.lightboxIndex];
      if (item) api()?.save_asset_as(item.file, item.name || "image.png");
    });
    $("btnLbOpenExt").addEventListener("click", () => {
      const item = state.lightboxItems[state.lightboxIndex];
      if (item) api()?.open_asset(item.file);
    });

    setupDialog($("renameDialog"));
    $("btnRenameCancel").addEventListener("click", () => closeTopLayer($("renameDialog")));
    $("renameForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = $("renameInput").value.trim();
      const note = state.notebook.notes.find((n) => n.id === state.renameTargetId);
      if (note && val) {
        note.title = val.slice(0, 32);
        renderNoteTabs();
        scheduleSave();
      }
      closeTopLayer($("renameDialog"));
    });

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", async (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        await saveNow(true);
      } else if (e.ctrlKey && e.key.toLowerCase() === "q") {
        e.preventDefault();
        await saveNow(false);
        api()?.close_app();
      } else if (e.ctrlKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        switchMode("notes");
        $("btnNewNote").click();
      } else if (e.ctrlKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        if (state.notebook.active_tab === "slides") loadSlides();
        else $("btnAddNoteImage").click();
      } else if ($("lightboxDialog").open) {
        if (e.key === "ArrowLeft") stepLightbox(-1);
        else if (e.key === "ArrowRight") stepLightbox(1);
        else if (e.key === " ") {
          e.preventDefault();
          toggleLightboxAuto();
        }
      } else if (state.notebook.active_tab === "slides" && document.activeElement?.tagName !== "INPUT") {
        if (e.key === "ArrowLeft") stepSlide(-1);
        else if (e.key === "ArrowRight") stepSlide(1);
        else if (e.key === " ") {
          e.preventDefault();
          toggleAutoPlay();
        }
      }
    });

    setupClipboardAndDrop();
  }

  async function init() {
    bindEvents();
    const initial = await api().get_initial_state();
    state.config = { ...state.config, ...(initial.config || {}) };
    state.notebook = initial.notebook;
    if (initial.load_state === "error") {
      state.canAutosave = false;
      setStatus(`Load failed (Ctrl+S to overwrite): ${initial.load_error}`, true);
    }

    applyWindowVisuals();
    renderNoteTabs();
    renderActiveNote();
    renderSlides();
    renderReminders();
    switchMode(state.notebook.active_tab || "notes", false);
    updateReminderTickAndBanner();

    if (initial.load_state !== "error") {
      updateFooterSummary(initial.load_state === "migrated" ? "Migrated ✓" : "Ready ✓");
    }

    setInterval(updateReminderTickAndBanner, 1000);
  }

  window.addEventListener("pywebviewready", init);
})();
