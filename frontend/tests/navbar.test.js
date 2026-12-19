import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLOSED, navReducer, isLinkActive, isBusinessPath } from '../src/components/common/navState.js';

const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const NAVBAR = read('components/common/Navbar.jsx');
const CSS = read('css/CommonCss/Navbar.css').replace(/\/\*[\s\S]*?\*\//g, ''); // without comments
const run = (state, ...types) => types.reduce((s, type) => navReducer(s, { type }), state);

test('choosing a link closes the dropdown and the mobile menu', () => {
  assert.deepEqual(run(CLOSED, 'toggleDropdown', 'closeAll'), CLOSED);
  assert.deepEqual(run(CLOSED, 'toggleMenu', 'toggleDropdown', 'closeAll'), CLOSED);
});

test('a route change (including Back/Forward) closes everything', () => {
  const open = { menuOpen: true, ddOpen: true };
  assert.deepEqual(navReducer(open, { type: 'closeAll' }), CLOSED);
  assert.equal(navReducer(CLOSED, { type: 'closeAll' }), CLOSED); // no re-render when already closed
});

test('mobile: the hamburger toggles the menu and always starts with the dropdown closed', () => {
  assert.deepEqual(run(CLOSED, 'toggleMenu'), { menuOpen: true, ddOpen: false });
  assert.deepEqual(run(CLOSED, 'toggleMenu', 'toggleDropdown', 'toggleMenu'), CLOSED);
});

test('dropdown: toggle, hover open is idempotent, Escape / click outside / focus out close it only', () => {
  assert.equal(run(CLOSED, 'toggleDropdown').ddOpen, true);
  assert.equal(run(CLOSED, 'toggleDropdown', 'toggleDropdown').ddOpen, false);
  const hovered = run(CLOSED, 'openDropdown');
  assert.equal(navReducer(hovered, { type: 'openDropdown' }), hovered);
  assert.deepEqual(run({ menuOpen: true, ddOpen: true }, 'closeDropdown'), { menuOpen: true, ddOpen: false });
  assert.equal(navReducer(CLOSED, { type: 'closeDropdown' }), CLOSED);
  assert.equal(navReducer(CLOSED, { type: 'unknown' }), CLOSED);
});

test('active link highlighting is unchanged', () => {
  assert.equal(isLinkActive('/', '/'), true);
  assert.equal(isLinkActive('/insurance', '/'), false); // Home is not underlined on a business page
  assert.equal(isLinkActive('/about', '/about'), true);
  assert.equal(isBusinessPath('/insurance', '/insurance'), true);
  assert.equal(isBusinessPath('/mutual-funds', '/insurance'), false);
});

test('Navbar wiring: route change, back/forward cache, Escape, outside click, focus out, mouse-only hover', () => {
  assert.match(NAVBAR, /useReducer\(navReducer, CLOSED\)/);
  assert.match(NAVBAR, /dispatch\(\{ type: 'closeAll' \}\);\s*\}, \[pathname, locationKey\]\)/);
  assert.match(NAVBAR, /addEventListener\('pageshow'/);
  assert.match(NAVBAR, /event\.persisted\) dispatch\(\{ type: 'closeAll' \}\)/);
  assert.match(NAVBAR, /event\.key !== 'Escape'/);
  assert.match(NAVBAR, /ddBtnRef\.current\?\.focus\(\)/); // focus returns to the button
  assert.match(NAVBAR, /addEventListener\('click', handleClickOutside\)/);
  assert.match(NAVBAR, /!e\.currentTarget\.contains\(e\.relatedTarget\)/);
  assert.equal((NAVBAR.match(/e\.pointerType === 'mouse'/g) || []).length, 2);
  // A desktop mouse click after the hover opened it must not close it again; keyboard/touch toggle.
  assert.match(NAVBAR, /dispatch\(\{ type: desktopMouse \? 'openDropdown' : 'toggleDropdown' \}\)/);
  assert.match(NAVBAR, /aria-expanded=\{ddOpen\}/);
  assert.match(NAVBAR, /aria-controls="businesses-menu"/);
  assert.match(NAVBAR, /id="businesses-menu"/);
  // Every navigation link closes the menus when chosen.
  const links = NAVBAR.match(/<(a|NavLink)\b[\s\S]*?<\/\1>/g) || [];
  assert.ok(links.length >= 4);
  for (const l of links) assert.match(l, /closeMenu/, l);
  assert.doesNotMatch(NAVBAR, /setDdOpen|setOpen\(/);
});

test('CSS: the dropdown is shown only by the .open state, never by :hover or :focus-within', () => {
  const showRules = CSS.match(/[^{}]*\.dd-menu\s*\{\s*display:\s*flex;?\s*\}/g) || [];
  assert.ok(showRules.length >= 1);
  for (const rule of showRules) {
    assert.match(rule, /\.dd\.open \.dd-menu/);
    assert.doesNotMatch(rule, /:hover|:focus-within/);
  }
  assert.doesNotMatch(CSS, /\.dd:(hover|focus-within)/);
});
