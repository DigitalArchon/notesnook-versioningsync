/*
This file is part of Digital Archon's unofficial fork of Notesnook

Copyright (C) 2026 Digital Archon

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

/**
 * Where a submenu goes: beside the menu its item is in, at the item's height, and
 * inside the window. Worked out on the screen, as a submenu's own submenu is placed
 * from the first menu's corner, not from that of the menu it belongs to.
 */
export function submenuPosition(submenu: HTMLElement, item: HTMLElement) {
  const menu = (item.closest(".menuContainer") || item).getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = submenu;
  const { clientWidth, clientHeight } = document.body;

  let left = menu.right;
  if (left + width > clientWidth)
    left = menu.left >= width ? menu.left - width : clientWidth - width;
  const top = Math.min(item.getBoundingClientRect().top, clientHeight - height);

  const parent = submenu.offsetParent;
  const from = parent?.getBoundingClientRect();
  return {
    top: Math.max(0, top) - (from?.top || 0) - (parent?.clientTop || 0),
    left: Math.max(0, left) - (from?.left || 0) - (parent?.clientLeft || 0)
  };
}
