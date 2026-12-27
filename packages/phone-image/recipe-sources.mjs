// What recipe.mjs reads out of the Dockerfile and out of a program, apart so it is tested alone.

/** The addresses in the Dockerfile, each with the checksum written beside it. */
export function dockerfileSources(text) {
  const sums = [...text.matchAll(/echo '([0-9a-f]{64}) {2}([^']+)'/g)];
  return [...text.matchAll(/curl -fsSL\S* (?:(?!https)\S+ )?(https:\/\/\S+)/g)].flatMap((found) => {
    const sum = sums.find((s) => s.index > found.index);
    const url = found[1];
    if (sum === undefined || /\.gpg$/.test(url)) return [];
    const kind = /\.(tgz|tar\.gz|tar\.xz)$/.test(url) ? "tar" : "file";
    return [{ kind, urls: [url], sha256: sum[1] }];
  });
}

/** Where the last loaded byte of an ELF file is. */
export function loadedBytes(header) {
  const at = Number(header.readBigUInt64LE(32));
  const size = header.readUInt16LE(54);
  let end = at + size * header.readUInt16LE(56);
  for (let i = 0; i < header.readUInt16LE(56); i++) {
    const entry = at + i * size;
    if (entry + size > header.length) throw new Error("Program headers are not at the start");
    end = Math.max(
      end,
      Number(header.readBigUInt64LE(entry + 8)) + Number(header.readBigUInt64LE(entry + 32)),
    );
  }
  return end;
}
