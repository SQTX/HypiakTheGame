// Szkielet pętli gry — tu będzie logika rozgrywki.
export function startLoop(canvas) {
  const ctx = canvas.getContext('2d');
  let last = performance.now();

  function update(_dt) {
    // TODO: logika gry
  }

  function render() {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#e6e8ee';
    ctx.font = '24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Hypiak The Game — gotowe do budowy', canvas.width / 2, canvas.height / 2);
  }

  function frame(now) {
    const dt = (now - last) / 1000;
    last = now;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
