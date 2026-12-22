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

type ChoiceProps = {
  /** For tests. */
  id: string;
  title?: string;
  value: string;
  options: { value: string; title: string }[];
  onChange: (value: string) => void;
};

/** A drop-down that looks as those in Notesnook's settings do. */
export function Choice({ id, title, value, options, onChange }: ChoiceProps) {
  return (
    <select
      data-test-id={id}
      title={title}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{
        backgroundColor: "var(--background-secondary)",
        outline: "none",
        border: "1px solid var(--border-secondary)",
        borderRadius: "5px",
        color: "var(--paragraph)",
        padding: "5px",
        maxWidth: "100%"
      }}
    >
      {options.map(({ value, title }) => (
        <option key={value} value={value}>
          {title}
        </option>
      ))}
    </select>
  );
}
