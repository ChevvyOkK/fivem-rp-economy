import { EVENTS } from '../shared/catalog';

// Display only: the client never decides an amount, it shows what the server last sent.
let balance: { cash: number; bank: number } | null = null;

const money = (value: number) => `$${value.toLocaleString('en-US')}`;

onNet(EVENTS.balance, (cash: number, bank: number) => {
  balance = { cash, bank };
});

on('onClientResourceStart', (resourceName: string) => {
  if (resourceName === GetCurrentResourceName()) emitNet(EVENTS.requestBalance);
});

// GTA text natives: set style, open a text command, add the string, draw at screen coordinates.
// They only draw for the current frame, so the HUD is redrawn every tick.
function drawRightAligned(text: string, y: number, scale: number, rgb: [number, number, number]): void {
  SetTextFont(4);
  SetTextScale(scale, scale);
  SetTextColour(rgb[0], rgb[1], rgb[2], 255);
  SetTextOutline();
  SetTextRightJustify(true);
  // Right-justified text is laid out between the wrap bounds; 0.985 keeps it off the screen edge.
  SetTextWrap(0.0, 0.985);
  BeginTextCommandDisplayText('STRING');
  AddTextComponentSubstringPlayerName(text);
  EndTextCommandDisplayText(0.0, y);
}

setTick(() => {
  if (!balance) return;
  drawRightAligned(money(balance.cash), 0.025, 0.55, [111, 227, 154]);
  drawRightAligned(`Банк ${money(balance.bank)}`, 0.065, 0.4, [143, 182, 255]);
});
