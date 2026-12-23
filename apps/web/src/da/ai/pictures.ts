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

import { isFeatureAvailable } from "@notesnook/common";
import { GivenPicture } from "@notesnook/core";
import {
  ImageCompressionOptions,
  useStore as useSettingStore
} from "../../stores/setting-store";
import { compressImage } from "../../utils/image-compressor";

/**
 * A picture an app gives, made smaller as the dialog for attaching pictures
 * does: always, unless the user turned that off and their plan allows it.
 */
export async function asNotesnookKeepsIt(
  picture: GivenPicture
): Promise<GivenPicture> {
  const { name, mime, data } = picture;
  const isOff =
    useSettingStore.getState().imageCompression ===
      ImageCompressionOptions.DISABLE &&
    (await isFeatureAvailable("fullQualityImages")).isAllowed;
  const isSmall = data.length < 30_000;
  if (isOff || isSmall || mime === "image/gif") return picture;
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const smaller = await compressImage(new File([bytes], name, { type: mime }), {
    maxWidth: (naturalWidth) => Math.min(1920, naturalWidth * 0.7),
    width: (naturalWidth) => naturalWidth,
    height: (_, naturalHeight) => naturalHeight,
    resize: "contain",
    quality: 0.7
  });
  if (smaller.size >= bytes.length) return picture;
  return { name, mime: smaller.type, data: await base64(smaller) };
}

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
