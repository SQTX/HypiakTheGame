import { startLoop } from './game.js';

const $conn = document.getElementById('conn');
const $players = document.getElementById('players');
const $ping = document.getElementById('ping');

// `io` dostarcza /socket.io/socket.io.js (serwowane przez serwer)
const socket = window.io();

socket.on('connect', () => {
  $conn.textContent = 'online';
  $conn.className = 'badge badge--ok';
});

socket.on('disconnect', () => {
  $conn.textContent = 'offline';
  $conn.className = 'badge badge--off';
});

socket.on('players:count', (n) => {
  $players.textContent = n;
});

setInterval(() => {
  if (!socket.connected) return;
  socket.emit('ping:client', performance.now(), (sentAt) => {
    $ping.textContent = Math.round(performance.now() - sentAt);
  });
}, 2000);

startLoop(document.getElementById('game'));
