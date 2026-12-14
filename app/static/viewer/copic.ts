// Approximate screen colours measured from the central half of each scan at
// https://copic.jp/en/color/sketch/ (median RGB). Rings run clockwise from noon.
// The colourless blender (0) represents white paper.
const swatches = [
  `
    0:ffffff N-0:e8ecee N-1:dcdcdc N-2:aeb1b8 N-3:999ea4 N-4:787d83 N-5:5c6063 N-6:43464d
    N-7:2a2e32 N-8:27272c N-9:212323 N-10:19191a 100:1c1b20 110:1f191b
  `,
  `
    C-00:fcfdff C-0:f2f7fc C-1:e2eaf3 C-2:d3dee7 C-3:b0bcc8 C-4:95a0ae C-5:7d8893 C-6:616a76
    C-7:49525c C-8:343b42 C-9:2b2a35 C-10:241f29 T-0:e3e5e4 T-1:cdcdcc T-2:b5b5b2 T-3:999a97
    T-4:767875 T-5:696d68 T-6:505653 T-7:373e3b T-8:2a3330 T-9:26292c T-10:211d21 W-00:f0f0eb
    W-0:f0eae0 W-1:e4ded2 W-2:d1c7b8 W-3:bbaf9f W-4:ab9f90 W-5:8a7a6b W-6:776a5c W-7:473f35
    W-8:423b32 W-9:332d26 W-10:312d26
  `,
  `
    R89:7a121f R29:9c0815 R59:831626 R27:a30e16 YR27:ab6012 YR18:cd4f1e YR68:ff6b1a YR09:ef7045
    Y26:bc850f Y28:bda060 Y38:ff9b17 YG99:4b4913 YG67:4a6d30 YG97:68661b G29:215938 G28:286138
    G99:535c20 G16:1e874f BG78:346467 BG49:057d6f BG09:157c84 BG99:626343 B79:19249f B39:193477
    B69:1e32c0 B29:0f3ed2 B99:314466 BV29:1e202b BV08:423370 V09:3d1672 V99:483443 RV99:33141f
    RV69:530c28 RV29:9c102a RV19:871945 RV09:b31d64 E49:3b261b E79:462a25 E18:652a1c E89:4b3b1d
    E19:7d2d15 E59:5b3c21 E29:77301f
  `,
  `
    R39:a11f3e R37:ad1d37 R08:bb3324 R46:df294b R17:cc3b34 YR07:ff6f22 YR16:ff8d1c YR14:fe912f
    YR24:f19d22 Y17:ffa716 Y19:ffaf02 Y18:ffc313 Y35:ffbc44 YG09:3eac32 YG17:6fa037 YG95:9c932f
    YG45:76aa6a G07:2f892e G19:248f48 G46:4f7e4b G17:31904e BG96:5e694c BG75:467375 BG07:178999
    BG18:3f837b BG15:2ea88b B37:1f4e8e B28:134ed7 B18:1750c6 B97:416390 B26:3069cd B06:167ed8
    BV04:4955a4 BV25:615e70 V17:543875 V28:605e69 FV:6c45e0 RV17:c52271 RV66:8c4478 RV14:fd376a
    RV06:ff31c3 RV25:e75b8f E77:613d37 E47:714a36 E07:913c39 E09:953f1f E87:67552b E37:854c1b
    E57:7b512e E39:955012 E08:a84628
  `,
  `
    R56:ad4d60 R24:dd4545 R05:f84525 R35:fe4659 R85:e16b8d R14:fe655c YR23:eba12b YR04:ff9c2c
    YR15:ff9f2d YR02:ff9f5a YR65:ffa660 Y21:f9c665 Y15:fece29 Y23:facb7a Y08:ffdd2c YG07:6ec63e
    YG63:93ad68 YG25:96cb39 YG93:b5b66e YG03:a8c556 G85:767d51 G09:34a34b G05:35a546 G94:7f965e
    FG:57b744 BG05:34abc0 BG57:54aaad BG93:a1a682 BG45:63cbc4 FBG:65c8ea BG72:98c0c3 B66:5764cd
    B16:2788e4 FB:397cfa B05:2391ea B34:5f81bb B14:54a3dd B23:6c99e7 BV17:646991 BV23:7c798f
    BV13:7a82d4 V06:b34ba2 V25:9483aa V05:dc69bb V95:ac8a9d RV04:ff4fa8 RV95:ba8aa0 RV55:f27bc4
    RV34:f183ac RV13:ff7eaa FRV:ff8ad3 E17:984d33 E27:8f5139 E44:8a6643 E99:a55f23 E25:a3654c
    E15:ab663c E74:916e68 E04:a36f71 E23:bb7650 E71:ae8b83
  `,
  `
    R43:ff697f R22:ff7e73 R83:f08dab R32:ff9990 R02:ffb891 R21:ffb5a4 R20:ffc3b2 YR12:ffac4a
    FYR:ffc376 YR61:ffbf92 YR21:ffd16a YR01:ffcb92 YR82:ffd09d Y32:ffda98 Y13:ffe55c FY:ffe37a
    Y11:ffed7f Y06:ffff31 YG13:a6ce4a YG23:b8d44c YG05:9deb48 YG06:98eb5d YG61:bed09a YG91:dfd0a3
    G14:67be54 G03:68cf74 G24:96be7b G82:a6c475 G02:7edb8a G43:a9ca76 BG13:6dd7c1 BG02:68d8f0
    BG53:86d7dc BG34:85e0b6 BG23:85e1c4 BG32:92e7cd B04:3ab2f5 B45:749cd4 B24:65a4fb B95:7fa2ce
    B93:9bbbdd B52:93c3db B02:7cd2fe B63:bbbff8 B12:99d8fe BV34:8184b3 BV02:9f97e1 BV11:b1a0d0
    V15:bb7dc7 V04:e165f6 V22:b8b0c5 V12:e9a3e1 V93:d3bcca RV23:ffa1bc RV93:deb4c7 RV32:fbb1bc
    RV42:feb8aa RV63:fbb1ea RV21:ffb7bd RV11:febdbd E35:c9874d E84:af9b61 E43:bf9f74 E13:d3996d
    E34:dd9965 E97:fe8e5a E55:d1a66a E33:e39e6c E11:e0b897 E70:dcc4be E95:ffbd8f E53:f9c18a
  `,
  `
    R12:ffc8a1 R81:fcc1d7 R11:ffd0bd R30:ffd9bf R01:ffdfc6 R00:fbe2d3 R000:fff8e7 R0000:fffdf3
    YR00:fed4a3 YR31:ffdc7b YR20:fee09c YR000:ffe3c6 YR0000:f9eddf YR30:fffdde Y02:fffb5f Y04:fffe56
    Y00:fffeae Y000:fffed8 Y0000:ffffe0 YG01:cce85b YG00:e2e57c YG41:baf5a6 YG11:d5fba1 YG0000:f3f2bf
    FYG:f3ff81 YG21:fefe73 G21:b0cd8b G12:c0e3a8 G00:c7fcdf G40:e1f8be G000:e1feee G20:f5fcbe
    G0000:f0fffa BG01:89f2f9 BG90:dde1d0 BG000:d1f8fe BG70:eaf0f0 BG11:d0feef BG10:ddfef1 BG0000:eafdff
    B32:a6d4ff B91:bcd0e5 B21:b5dcfe B01:a0f1fd B41:c4e2fc B00:bffcfe B60:eeecfe B000:dcffff
    B0000:edfffe BV01:b5ade5 BV20:b2b4d0 BV31:cdc9e8 BV00:dfc3e9 BV000:e9d3f1 BV0000:efe9f2 V01:f5aade
    V91:e3d0db V20:d9d5e1 V000:ffe4f7 V0000:fff5fd RV02:ffc6e2 RV52:fed1f8 RV10:ffd6e0 RV91:f5e1ed
    RV00:ffe4e8 RV000:fff0f4 RV0000:fff6f7 E31:eec691 E93:ffbba2 E02:ffc097 E21:fecf9a E42:edd4af
    E81:e8dfb7 E01:ffd8b5 E41:fae2bb E50:fce5c5 E40:f4e8d6 E51:ffe6c5 E30:ffe8be E00:ffe8d8
    E000:ffeede E0000:fffbf1
  `,
];
export const rings = swatches.map(row =>
  row
    .trim()
    .split(/\s+/)
    .map(item => {
      const [code, rgb] = item.split(':');
      return { code, hex: '#' + rgb };
    }),
);
