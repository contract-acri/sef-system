/* SEF configuration — the only file you need to edit after deploying the Apps Script. */
window.SEF_API = 'https://script.google.com/macros/s/AKfycbzVn9bI7b4zXV3FiY2___C-vT-_yMFiLi0tRBaAqfguel6vFrmETnM3M9Bduwf1L0X9WQ/exec';

// Refuse to run inside someone else's frame (click-jacking protection; GitHub Pages cannot send headers)
if (window.top !== window.self) { try { window.top.location = window.self.location; } catch (e) { document.documentElement.style.display = 'none'; } }
