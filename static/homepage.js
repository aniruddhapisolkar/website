(() => {
  "use strict";

  const carousel = document.querySelector(".arc-carousel");
  if (!carousel) return;

  const stage = carousel.querySelector(".arc-wave-stage");
  const drum = carousel.querySelector(".arc-wave-drum");
  const cards = [...drum.querySelectorAll(".arc-card")];
  const copies = cards.map((card) => card.querySelector(".arc-card-copy"));
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const count = cards.length;
  const sliceCount = 12; // ~0.1px max curve error on desktop with 3x fewer GPU layers.
  const cylinderDepth = 0.48; // R / D0: concave drum wrap strength.
  const maxTheta = 1.42; // Keep cards well clear of the camera plane.
  const dragFollowTau = 14;
  const wheelFollowTau = 55;
  const coastTau = 380;
  const settleTau = 210;
  const wheelIdleMs = 85;
  const wheelTailMs = 45;
  const nudgeThreshold = 0.2;
  const svgNS = "http://www.w3.org/2000/svg";

  const surfaces = copies.map((copy, i) => {
    const fragment = document.createDocumentFragment();
    const shell = document.createElementNS(svgNS, "svg");
    const outline = document.createElementNS(svgNS, "path");
    shell.classList.add("arc-card-shell");
    shell.setAttribute("aria-hidden", "true");
    shell.append(outline);
    fragment.append(shell);

    const slicesWrap = document.createElement("div");
    slicesWrap.className = "arc-card-slices";
    slicesWrap.setAttribute("aria-hidden", "true");
    const slices = [];

    // All strips show a different window of the same full-width Markdown
    // projected onto one shared concave cylinder. The original remains an
    // invisible hit/focus/accessibility layer aligned over the centered card.
    const liveLinks = [...copy.querySelectorAll("a")];
    const sliceLinkGroups = liveLinks.map(() => []);

    for (let strip = 0; strip < sliceCount; strip++) {
      const slice = document.createElement("div");
      slice.className = "arc-card-slice";
      const face = copy.cloneNode(true);
      face.inert = true;
      face.removeAttribute("id");
      face.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
      face.querySelectorAll("a").forEach((node, linkIdx) => {
        if (sliceLinkGroups[linkIdx]) sliceLinkGroups[linkIdx].push(node);
      });
      slice.append(face);
      slicesWrap.append(slice);
      slices.push({ slice, face });
    }
    fragment.append(slicesWrap);

    cards[i].append(fragment);
    copy.addEventListener("scroll", () => {
      const scrollTop = copy.scrollTop;
      slices.forEach(({ face }) => { face.scrollTop = scrollTop; });
    }, { passive: true });

    // Mirror hover and keyboard focus states from the transparent live layer
    // onto the curved visual slices so links feel natively interactive.
    liveLinks.forEach((link, linkIdx) => {
      const mirrors = sliceLinkGroups[linkIdx];
      const toggle = (cls, on) => mirrors.forEach((el) => el.classList.toggle(cls, on));
      link.addEventListener("pointerenter", () => toggle("is-hovered", true));
      link.addEventListener("pointerleave", () => toggle("is-hovered", false));
      link.addEventListener("focus", () => toggle("is-focused", true));
      link.addEventListener("blur", () => toggle("is-focused", false));
    });

    return {
      outline,
      slicesWrap,
      slices,
      visible: true,
      lastSlot: NaN,
      lastLayoutVersion: -1,
    };
  });

  let position = 0;
  let target = 0;
  let velocity = 0; // Cards per millisecond.
  let activeSettleTau = settleTau;
  let mode = "idle"; // "idle" | "drag" | "wheel" | "coast" | "settle"
  let selected = -1;
  let frame = 0;
  let previousTime = 0;
  let layoutVersion = 0;

  let cardWidth = 0;
  let arcPitch = 0;
  let cardHeight = 0;
  let cylinderRadius = 0;
  let centerX = 0;
  let centerY = 0;
  let dragDistance = 0;
  let maxVisibleTheta = maxTheta;
  let stripBounds = [];
  let samplePositions = [];
  let cornerInsets = [];

  let drag = null;
  let suppressClick = false;
  let wheelStartPos = 0;
  let wheelTarget = 0;
  let lastWheelTime = 0;

  const wrap = (index) => ((index % count) + count) % count;

  function stepSpring(pos, vel, targetPos, tau, dt) {
    const offset = pos - targetPos;
    const decay = Math.exp(-dt / tau);
    const slope = vel + offset / tau;
    return {
      pos: targetPos + (offset + slope * dt) * decay,
      vel: (vel - (slope * dt) / tau) * decay,
    };
  }

  function setCurrent(index) {
    if (index === selected) return;
    if (cards[selected]?.contains(document.activeElement)) stage.focus({ preventScroll: true });
    selected = index;
    cards.forEach((card, i) => {
      const current = i === index;
      card.classList.toggle("is-current", current);
      card.setAttribute("aria-hidden", String(!current));
      copies[i].inert = !current;
      copies[i].tabIndex = current && !card.classList.contains("arc-card--empty") ? 0 : -1;
    });
  }

  // Project a strip onto the stage. Adjoining strips share exact edge coordinates.
  function projectStrip(left, right, width) {
    const dx = (right.x - left.x) / width;
    const dw = (right.w - left.w) / width;
    return `matrix3d(${dx + centerX * dw}, ${centerY * dw}, 0, ${dw}, 0, 1, 0, 0, 0, 0, 1, 0, ${left.x + centerX * left.w}, ${centerY * left.w - cardHeight / 2}, 0, ${left.w})`;
  }

  // True 3D perspective projection onto a single shared concave cylinder.
  function sample(across, slot) {
    const arcPos = slot * arcPitch + (across - cardWidth / 2);
    const theta = Math.max(-maxTheta, Math.min(maxTheta, arcPos / cylinderRadius));
    const x = cylinderRadius * Math.sin(theta);
    const w = 1 - cylinderDepth * (1 - Math.cos(theta));
    return { x, w };
  }

  function render() {
    if (!cardWidth || !cardHeight || !cylinderRadius) return;
    const halfCardTheta = cardWidth / (2 * cylinderRadius);

    cards.forEach((card, i) => {
      const slot = wrap(i - position + count / 2) - count / 2;
      const slotTheta = (slot * arcPitch) / cylinderRadius;
      const visible = Math.abs(slotTheta) - halfCardTheta < maxVisibleTheta;
      const surface = surfaces[i];

      if (!visible) {
        if (surface.visible) {
          card.style.visibility = "hidden";
          surface.visible = false;
        }
        return;
      }

      if (!surface.visible) {
        card.style.visibility = "visible";
        surface.visible = true;
      }

      const distance = Math.abs(slot);
      const angleNorm = Math.min(1, Math.abs(slotTheta) / 1.25);
      const ink = 0.28 + 0.72 * Math.cos(angleNorm * Math.PI * 0.5) ** 1.15;

      card.style.zIndex = String(Math.max(0, Math.round(100 - distance * 10)));

      const geomChanged =
        surface.lastLayoutVersion !== layoutVersion ||
        Math.abs(slot - surface.lastSlot) > 1e-5;

      if (geomChanged) {
        const top = [];
        const bottom = [];
        for (let k = 0; k < samplePositions.length; k++) {
          const { x, w } = sample(samplePositions[k], slot);
          const px = (centerX + x / w).toFixed(2);
          const halfY = (cardHeight / 2 - cornerInsets[k]) / w;
          top.push(`${px},${(centerY - halfY).toFixed(2)}`);
          bottom.push(`${px},${(centerY + halfY).toFixed(2)}`);
        }
        bottom.reverse();
        surface.outline.setAttribute("d", `M${top.join(" L")} L${bottom.join(" L")} Z`);

        surface.slices.forEach(({ slice }, j) => {
          const bound = stripBounds[j];
          const left = sample(bound.start, slot);
          const right = sample(bound.end, slot);
          slice.style.transform = projectStrip(left, right, bound.width);
        });
      }

      surface.slicesWrap.style.visibility = "visible";
      surface.slicesWrap.style.opacity = ink.toFixed(4);

      const copy = copies[i];
      const interactive = i === selected && distance < 0.12;
      copy.style.visibility = interactive ? "visible" : "hidden";
      copy.style.opacity = "0";
      copy.style.pointerEvents = interactive ? "auto" : "none";
      if (interactive && geomChanged) {
        const tx = centerX + slot * arcPitch - cardWidth / 2;
        const ty = centerY - cardHeight / 2;
        copy.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      }

      surface.lastSlot = slot;
      surface.lastLayoutVersion = layoutVersion;
    });
  }

  function enterSettle(next, speed) {
    target = next;
    velocity = speed;
    const dist = Math.abs(target - position);
    const absSpeed = Math.abs(speed);
    activeSettleTau = absSpeed > 0.0006 && dist > 0.05
      ? Math.max(160, Math.min(260, dist / absSpeed))
      : settleTau;
    mode = "settle";
  }

  function pickNudgeTarget(startPos, movedDelta, speed, leadMs) {
    const origin = Math.round(startPos);
    let dest = Math.round(position + speed * leadMs);
    if (dest === origin && Math.abs(movedDelta) >= nudgeThreshold) {
      dest = origin + Math.sign(movedDelta);
    }
    return dest;
  }

  function finishWheel() {
    const totalMove = wheelTarget - wheelStartPos;
    if (Math.abs(velocity) > 0.0022) {
      mode = "coast";
      return;
    }
    goTo(pickNudgeTarget(wheelStartPos, totalMove, velocity, 220), velocity);
  }

  function animate(now) {
    const elapsed = previousTime ? Math.max(1, Math.min(now - previousTime, 48)) : 16;

    if (reducedMotion.matches) {
      if (mode === "drag" && drag?.started) {
        position = drag.target;
      } else if (mode === "wheel") {
        position = wheelTarget;
      } else if (mode === "settle") {
        position = target;
      } else if (mode === "coast") {
        position = Math.round(position + velocity * coastTau);
      }
      velocity = 0;
      if (mode !== "drag") mode = "idle";
    } else if (mode === "drag" && drag?.started) {
      const prev = position;
      position += (drag.target - position) * (1 - Math.exp(-elapsed / dragFollowTau));
      velocity = (position - prev) / elapsed;
    } else if (mode === "wheel") {
      ({ pos: position, vel: velocity } = stepSpring(position, velocity, wheelTarget, wheelFollowTau, elapsed));
      const idleFor = now - lastWheelTime;
      const tailSettled = idleFor >= wheelTailMs &&
        Math.abs(wheelTarget - position) < 0.02 &&
        Math.abs(velocity) < 0.0006;
      if (idleFor >= wheelIdleMs || tailSettled) {
        finishWheel();
      }
    } else if (mode === "coast") {
      const decay = Math.exp(-elapsed / coastTau);
      position += velocity * coastTau * (1 - decay);
      velocity *= decay;
      if (Math.abs(velocity) <= 0.0017) {
        const candidate = Math.round(position + velocity * 260);
        const ahead = (candidate - position) * velocity >= -0.02 * Math.abs(velocity);
        if (ahead || Math.abs(velocity) <= 0.0006) {
          enterSettle(candidate, velocity);
        }
      }
    } else if (mode === "settle") {
      ({ pos: position, vel: velocity } = stepSpring(position, velocity, target, activeSettleTau, elapsed));
      if (Math.abs(position - target) < 0.0004 && Math.abs(velocity) < 0.000008) {
        position = target;
        velocity = 0;
        mode = "idle";
      }
    }

    setCurrent(wrap(Math.round(position)));
    render();

    const dragMoving = mode === "drag" && drag?.started && Math.abs(drag.target - position) >= 0.0001;
    const keepGoing = !reducedMotion.matches &&
      (dragMoving || mode === "wheel" || mode === "coast" || mode === "settle");

    if (keepGoing) {
      previousTime = now;
      frame = requestAnimationFrame(animate);
    } else {
      previousTime = 0;
      frame = 0;
    }
  }

  function scheduleFrame() {
    if (!frame) {
      previousTime = performance.now();
      frame = requestAnimationFrame(animate);
    }
  }

  function layout() {
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    if (!stageWidth || !stageHeight) return;

    const narrow = stageWidth < 640;
    const preferredWidth = narrow
      ? stageWidth * 0.84
      : Math.max(stageWidth * 0.42, Math.min(stageWidth * 0.56, 480));
    const width = Math.round(Math.min(preferredWidth, 680));
    const height = Math.round(Math.min(width * 2.2, stageHeight * 0.86));
    const gap = Math.round(narrow ? 16 : Math.max(18, Math.min(28, stageWidth * 0.018)));

    cardWidth = width;
    arcPitch = width + gap;
    cardHeight = height;
    cylinderRadius = Math.max(width * 1.35, stageWidth * 0.8);
    centerX = Math.round(stageWidth / 2);
    centerY = Math.round(stageHeight / 2);
    dragDistance = Math.min(width * 0.85, stageWidth * 0.56);

    // Exact integer-pixel strip bounds eliminate floating-point seams & flicker.
    stripBounds = Array.from({ length: sliceCount }, (_, strip) => {
      const start = Math.round((strip * width) / sliceCount);
      const end = Math.round(((strip + 1) * width) / sliceCount);
      return { start, end, width: end - start };
    });

    surfaces.forEach(({ slices }) => {
      slices.forEach(({ slice, face }, strip) => {
        const { start, width: sw } = stripBounds[strip];
        const pad = strip < sliceCount - 1 ? 0.5 : 0;
        slice.style.width = `${sw + pad}px`;
        face.style.left = `${-start}px`;
      });
    });

    // Find the angle whose projected edge just exits the viewport (+64px buffer).
    maxVisibleTheta = maxTheta;
    for (let step = 1; step <= 140; step++) {
      const th = (step / 140) * maxTheta;
      const w = 1 - cylinderDepth * (1 - Math.cos(th));
      if ((cylinderRadius * Math.sin(th)) / w > centerX + 64) {
        maxVisibleTheta = th;
        break;
      }
    }

    const cornerRadius = Math.min(6, width / 2, height / 2);
    const cornerSteps = 8;
    const cornerOffsets = Array.from(
      { length: cornerSteps + 1 },
      (_, step) => (cornerRadius * step) / cornerSteps,
    );
    const curveSamples = Array.from({ length: 23 }, (_, j) => ((j + 1) * width) / 24);
    samplePositions = [
      ...cornerOffsets,
      ...curveSamples.filter((across) => across > cornerRadius && across < width - cornerRadius),
      ...cornerOffsets.map((across) => width - across).reverse(),
    ];
    cornerInsets = samplePositions.map((across) => {
      const inset = Math.max(0, cornerRadius - Math.min(across, width - across));
      return cornerRadius - Math.sqrt(Math.max(0, cornerRadius ** 2 - inset ** 2));
    });
    layoutVersion += 1;

    stage.style.setProperty("--arc-width", `${width}px`);
    stage.style.setProperty("--arc-height", `${height}px`);
    stage.style.setProperty("--arc-radius", `${cornerRadius}px`);
    render();
  }

  function goTo(next, speed = velocity) {
    enterSettle(next, speed);
    scheduleFrame();
  }

  function step(direction) {
    const base = mode === "settle" ? Math.round(target) : Math.round(position);
    goTo(base + direction);
  }

  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick = false;
    if (event.target.closest("a, button, input, select, textarea") ||
        (event.pointerType === "mouse" && event.target.closest("pre"))) return;
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startPos: position,
      target: position,
      samples: [{ pos: position, time: performance.now() }],
      started: false,
    };
  });

  stage.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (!drag.started) {
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(event.clientY - drag.y)) return;
      drag.startPos = position;
      drag.started = true;
      mode = "drag";
      stage.setPointerCapture(event.pointerId);
      stage.classList.add("is-dragging");
    }
    const now = performance.now();
    drag.target = drag.startPos - dx / dragDistance;
    drag.samples.push({ pos: drag.target, time: now });
    const cutoff = now - 110;
    while (drag.samples.length > 2 && drag.samples[0].time < cutoff) {
      drag.samples.shift();
    }
    scheduleFrame();
  });

  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const released = drag;
    drag = null;
    if (!released.started) return;

    const now = performance.now();
    const cutoff = now - 90;
    const recent = released.samples.filter((s) => s.time >= cutoff);
    let speed = 0;
    if (event.type === "pointerup" && recent.length >= 2 && now - recent[recent.length - 1].time < 65) {
      const first = recent[0];
      const last = recent[recent.length - 1];
      const span = last.time - first.time;
      if (span >= 8) {
        speed = (last.pos - first.pos) / span;
      }
    }
    speed = Math.max(-0.02, Math.min(0.02, speed));

    suppressClick = true;
    stage.classList.remove("is-dragging");

    if (Math.abs(speed) > 0.0022) {
      velocity = speed;
      mode = "coast";
      scheduleFrame();
      return;
    }

    goTo(pickNudgeTarget(released.startPos, position - released.startPos, speed, 240), speed);
  }

  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);

  stage.addEventListener("click", (event) => {
    if (suppressClick) {
      event.preventDefault();
      suppressClick = false;
      return;
    }
    const index = cards.indexOf(event.target.closest(".arc-card"));
    if (index < 0 || (index === selected && mode === "idle")) return;
    const anchor = mode === "settle" ? Math.round(target) : Math.round(position);
    const distance = wrap(index - anchor + count / 2) - count / 2;
    goTo(anchor + distance);
  });

  stage.addEventListener("wheel", (event) => {
    if (event.ctrlKey || drag?.started) return;
    const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
    const delta = vertical ? event.deltaY : event.deltaX;
    if (!delta) return;

    const scrollable = event.target.closest(".is-current .arc-card-copy");
    if (vertical && scrollable && (delta > 0
      ? scrollable.scrollTop + scrollable.clientHeight < scrollable.scrollHeight - 1
      : scrollable.scrollTop > 0)) return;

    event.preventDefault();
    const pixels = delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientWidth : 1);
    const scale = Math.max(260, Math.min(dragDistance * 1.05, 360));
    const movement = Math.max(-0.9, Math.min(0.9, pixels / scale));

    if (mode !== "wheel") {
      wheelStartPos = position;
      wheelTarget = position;
      mode = "wheel";
    }
    wheelTarget += movement;
    lastWheelTime = performance.now();
    scheduleFrame();
  }, { passive: false });

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (targetEl?.closest("input, textarea, select, [contenteditable], .lp-search-overlay, .lp-nav")) return;
    event.preventDefault();
    step(event.key === "ArrowRight" ? 1 : -1);
  });

  stage.tabIndex = 0;
  stage.setAttribute("aria-label", "Drag or use the left and right arrow keys to browse cards");
  carousel.classList.add("is-ready");
  setCurrent(0);
  layout();
  new ResizeObserver(layout).observe(stage);
})();
