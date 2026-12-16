"""cryptography 的纯 Python 替身 —— 只覆盖 pdfminer.six 实际用到的那一小块。

为什么需要它
------------
markitdown 的 PDF 能力依赖 pdfminer.six，而 `pdfminer/pdfdocument.py` 在**模块顶层**执行：

    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

所以只要转换任意 PDF（哪怕完全没加密），就会去加载 `cryptography` 的 Rust 原生扩展
`cryptography/hazmat/bindings/_rust.abi3.so`（本机实测 11.8 MB，而且只有它需要 cffi）。
下面任一种情况都会让这一步失败，从而让 markitdown 的 PDF 能力整体不可用：

  * wheel 的构建目标平台高于当前系统（与 onnxruntime 那次同类问题）；
  * 发布包为控制体积裁掉了 cryptography / cffi；
  * 原生扩展被加载策略拒绝。

本替身用纯 Python 实现 AES-128/192/256 的 CBC / ECB，正好覆盖 pdfminer 的全部调用面：

  * `PDFStandardSecurityHandlerV4.decrypt_aes128`    —— AESV2（V4/R4）加密 PDF
  * `PDFStandardSecurityHandlerV5.decrypt_aes256`    —— AESV3（V5/R6）加密 PDF
  * `PDFStandardSecurityHandlerV5._aes_cbc_encrypt`  —— R6 口令哈希

未加密的 PDF 完全不进这些分支，只需要 `default_backend` / `Cipher` / `algorithms` / `modes`
这几个名字存在即可（这正是"顶层 import 造成的硬依赖"）。

生效策略（可用环境变量 DOCUMENT_PARSER_CRYPTO_SHIM 覆盖）
--------------------------------------------------------
  auto（默认）  真 cryptography 能导入且**实际可用**时完全不接管，行为零变化；
                只有它不可用时才接管。也就是说：把 cryptography（以及只有它需要的 cffi）
                从发布包里删掉后，PDF 能力会自动由本替身接管，无需改任何业务代码。
  always        无论真模块是否可用都接管（用于验证"确实不再依赖 cryptography"）。
  never         永不接管，退回原生行为。

什么时候可以删掉这个文件
------------------------
目标环境里的 cryptography 能正常导入、且不在乎那 ~12 MB 体积时。否则建议保留作兜底。

正确性
------
AES 实现已与 LibreSSL / openssl 的 `aes-{128,192,256}-cbc` 逐字节比对（见文末 `_SELF_TEST`），
并用真实生成的 AESV2（V4/R4）加密 PDF 做过端到端文本提取验证。
"""

from __future__ import annotations

import importlib.machinery
import os
import sys
import types

_BLOCK = 16
_MASK = 0xFF

# --------------------------------------------------------------------------- #
# AES 核心（表格全部用程序生成，避免手抄常量出错）
# --------------------------------------------------------------------------- #


def _xtime(a: int) -> int:
    """GF(2^8) 上乘 2。"""
    a <<= 1
    return (a ^ 0x11B) & _MASK if a & 0x100 else a


def _build_tables():
    alog = [0] * 256
    log = [0] * 256
    x = 1
    for i in range(255):
        alog[i] = x
        log[x] = i
        x ^= _xtime(x)  # 乘 3：3 是 GF(2^8) 的生成元
    inv = [0] * 256
    for i in range(1, 256):
        inv[i] = alog[(255 - log[i]) % 255]
    sbox = [0] * 256
    for i in range(256):
        v = inv[i]
        y = v
        for _ in range(4):  # 仿射变换
            v = ((v << 1) | (v >> 7)) & _MASK
            y ^= v
        sbox[i] = y ^ 0x63
    rsbox = [0] * 256
    for i, v in enumerate(sbox):
        rsbox[v] = i

    def mul(a: int, b: int) -> int:
        if a == 0 or b == 0:
            return 0
        return alog[(log[a] + log[b]) % 255]

    return (
        sbox,
        rsbox,
        [mul(i, 2) for i in range(256)],
        [mul(i, 3) for i in range(256)],
        [mul(i, 9) for i in range(256)],
        [mul(i, 11) for i in range(256)],
        [mul(i, 13) for i in range(256)],
        [mul(i, 14) for i in range(256)],
    )


_SBOX, _RSBOX, _M2, _M3, _M9, _M11, _M13, _M14 = _build_tables()
# 状态按列主序排列：state[4 * col + row]
_SR_IDX = [4 * ((c + r) % 4) + r for c in range(4) for r in range(4)]  # ShiftRows
_ISR_IDX = [4 * ((c - r) % 4) + r for c in range(4) for r in range(4)]  # InvShiftRows


def _expand_key(key: bytes):
    nk = len(key) // 4
    nr = nk + 6
    w = [list(key[4 * i : 4 * i + 4]) for i in range(nk)]
    rcon = 1
    for i in range(nk, 4 * (nr + 1)):
        t = list(w[i - 1])
        if i % nk == 0:
            t = [_SBOX[b] for b in (t[1:] + t[:1])]
            t[0] ^= rcon
            rcon = _xtime(rcon)
        elif nk > 6 and i % nk == 4:
            t = [_SBOX[b] for b in t]
        w.append([a ^ b for a, b in zip(w[i - nk], t)])
    rks = []
    for r in range(nr + 1):
        rk: list[int] = []
        for c in range(4):
            rk.extend(w[4 * r + c])
        rks.append(rk)
    return rks, nr


def _encrypt_block(rks, nr: int, blk: bytes) -> bytes:
    sb = _SBOX
    rk0 = rks[0]
    s = [blk[i] ^ rk0[i] for i in range(16)]
    for r in range(1, nr):
        t = [sb[s[i]] for i in _SR_IDX]  # SubBytes + ShiftRows
        o = [0] * 16
        for c in range(4):
            j = 4 * c
            b0, b1, b2, b3 = t[j], t[j + 1], t[j + 2], t[j + 3]
            o[j] = _M2[b0] ^ _M3[b1] ^ b2 ^ b3
            o[j + 1] = b0 ^ _M2[b1] ^ _M3[b2] ^ b3
            o[j + 2] = b0 ^ b1 ^ _M2[b2] ^ _M3[b3]
            o[j + 3] = _M3[b0] ^ b1 ^ b2 ^ _M2[b3]
        rk = rks[r]
        s = [o[i] ^ rk[i] for i in range(16)]  # AddRoundKey
    t = [sb[s[i]] for i in _SR_IDX]
    rk = rks[nr]
    return bytes(t[i] ^ rk[i] for i in range(16))


def _decrypt_block(rks, nr: int, blk: bytes) -> bytes:
    rb = _RSBOX
    rk = rks[nr]
    s = [blk[i] ^ rk[i] for i in range(16)]
    # 直接逆向轮：InvShiftRows → InvSubBytes → AddRoundKey → InvMixColumns
    for r in range(nr - 1, 0, -1):
        t = [rb[s[i]] for i in _ISR_IDX]
        rk = rks[r]
        t = [t[i] ^ rk[i] for i in range(16)]
        o = [0] * 16
        for c in range(4):
            j = 4 * c
            b0, b1, b2, b3 = t[j], t[j + 1], t[j + 2], t[j + 3]
            o[j] = _M14[b0] ^ _M11[b1] ^ _M13[b2] ^ _M9[b3]
            o[j + 1] = _M9[b0] ^ _M14[b1] ^ _M11[b2] ^ _M13[b3]
            o[j + 2] = _M13[b0] ^ _M9[b1] ^ _M14[b2] ^ _M11[b3]
            o[j + 3] = _M11[b0] ^ _M13[b1] ^ _M9[b2] ^ _M14[b3]
        s = o
    t = [rb[s[i]] for i in _ISR_IDX]
    rk = rks[0]
    return bytes(t[i] ^ rk[i] for i in range(16))


# --------------------------------------------------------------------------- #
# 分组密码上下文（CBC / ECB）
# --------------------------------------------------------------------------- #


class _CipherContext:
    def __init__(self, key: bytes, iv: bytes | None, encrypt: bool, chain: bool):
        self._rks, self._nr = _expand_key(key)
        self._encrypt = encrypt
        self._chain = chain
        self._prev = iv if chain else b"\x00" * _BLOCK
        self._buf = b""

    def update(self, data: bytes) -> bytes:
        self._buf += bytes(data)
        n = (len(self._buf) // _BLOCK) * _BLOCK
        out = bytearray()
        for off in range(0, n, _BLOCK):
            block = self._buf[off : off + _BLOCK]
            if self._encrypt:
                x = bytes(a ^ b for a, b in zip(block, self._prev))
                result = _encrypt_block(self._rks, self._nr, x)
                if self._chain:
                    self._prev = result
            else:
                plain = _decrypt_block(self._rks, self._nr, block)
                result = bytes(a ^ b for a, b in zip(plain, self._prev))
                if self._chain:
                    self._prev = block
            out += result
        self._buf = self._buf[n:]
        return bytes(out)

    def update_into(self, data: bytes, buf) -> int:
        chunk = self.update(data)
        buf[0 : len(chunk)] = chunk
        return len(chunk)

    def finalize(self) -> bytes:
        if self._buf:
            leftover = len(self._buf)
            self._buf = b""
            raise ValueError(
                f"数据长度必须是 {_BLOCK} 字节的整数倍（多出 {leftover} 字节）"
            )
        return b""


class _Arc4Context:
    """RC4 流密码（cryptography 里写作 algorithms.ARC4）。pdfminer 不使用，
    但保留实现以便替身对其他调用方更稳妥。"""

    def __init__(self, key: bytes):
        s = list(range(256))
        j = 0
        for i in range(256):
            j = (j + s[i] + key[i % len(key)]) & _MASK
            s[i], s[j] = s[j], s[i]
        self._s = s
        self._i = 0
        self._j = 0

    def update(self, data: bytes) -> bytes:
        s = self._s
        i, j = self._i, self._j
        out = bytearray()
        for byte in data:
            i = (i + 1) & _MASK
            j = (j + s[i]) & _MASK
            s[i], s[j] = s[j], s[i]
            out.append(byte ^ s[(s[i] + s[j]) & _MASK])
        self._i, self._j = i, j
        return bytes(out)

    def update_into(self, data: bytes, buf) -> int:
        chunk = self.update(data)
        buf[0 : len(chunk)] = chunk
        return len(chunk)

    def finalize(self) -> bytes:
        return b""


# --------------------------------------------------------------------------- #
# 对外接口：algorithms / modes / Cipher / default_backend
# --------------------------------------------------------------------------- #


class AES:
    name = "AES"
    block_size = 128

    def __init__(self, key):
        key = bytes(key)
        if len(key) not in (16, 24, 32):
            raise ValueError(f"AES 密钥长度必须是 16/24/32 字节，收到 {len(key)}")
        self.key = key
        self.key_size = len(key) * 8


class ARC4:
    name = "ARC4"
    block_size = 0

    def __init__(self, key):
        key = bytes(key)
        if not 5 <= len(key) <= 256:
            raise ValueError(f"ARC4 密钥长度需在 5~256 字节之间，收到 {len(key)}")
        self.key = key
        self.key_size = len(key) * 8


class CBC:
    name = "CBC"

    def __init__(self, initialization_vector):
        iv = bytes(initialization_vector)
        if len(iv) != _BLOCK:
            raise ValueError(f"CBC 的 IV 必须是 {_BLOCK} 字节，收到 {len(iv)}")
        self.initialization_vector = iv


class ECB:
    name = "ECB"


class Cipher:
    def __init__(self, algorithm, mode, backend=None):
        self.algorithm = algorithm
        self.mode = mode
        self.backend = backend

    def encryptor(self):
        return _make_context(self.algorithm, self.mode, encrypt=True)

    def decryptor(self):
        return _make_context(self.algorithm, self.mode, encrypt=False)


def _make_context(algorithm, mode, *, encrypt: bool):
    if isinstance(algorithm, AES):
        if isinstance(mode, CBC):
            return _CipherContext(
                algorithm.key, mode.initialization_vector, encrypt, chain=True
            )
        if isinstance(mode, ECB):
            return _CipherContext(algorithm.key, None, encrypt, chain=False)
        raise NotImplementedError(
            f"纯 Python 替身只实现 CBC / ECB，收到 mode={getattr(mode, 'name', mode)!r}"
        )
    if isinstance(algorithm, ARC4):
        if mode is not None:
            raise NotImplementedError("ARC4 不接受 mode 参数")
        return _Arc4Context(algorithm.key)
    raise NotImplementedError(
        f"纯 Python 替身未实现该算法：{getattr(algorithm, 'name', algorithm)!r}"
    )


class _SoftwareBackend:
    name = "pure-python-software"


def default_backend():
    return _SoftwareBackend()


# --------------------------------------------------------------------------- #
# 注册为 cryptography
# --------------------------------------------------------------------------- #

_SHIM_VERSION = "0.0.0-purepython-shim"
_TARGET = "cryptography"


def _new_module(name: str, is_package: bool = False):
    """建一个规范的模块对象：带 __spec__（否则 importlib.util.find_spec 会抛 ValueError）。"""
    mod = types.ModuleType(name)
    spec = importlib.machinery.ModuleSpec(name, loader=None, is_package=is_package)
    mod.__spec__ = spec
    mod.__loader__ = None
    mod.__package__ = name if is_package else name.rpartition(".")[0] or None
    sys.modules[name] = mod
    return mod


def _register() -> None:
    root = _new_module(_TARGET, True)
    hazmat = _new_module(f"{_TARGET}.hazmat", True)
    backends = _new_module(f"{_TARGET}.hazmat.backends", True)
    primitives = _new_module(f"{_TARGET}.hazmat.primitives", True)
    ciphers = _new_module(f"{_TARGET}.hazmat.primitives.ciphers", True)
    algos = _new_module(f"{_TARGET}.hazmat.primitives.ciphers.algorithms", True)
    modes_mod = _new_module(f"{_TARGET}.hazmat.primitives.ciphers.modes", True)

    algos.AES = AES
    algos.ARC4 = ARC4
    algos.__all__ = ["AES", "ARC4"]

    modes_mod.CBC = CBC
    modes_mod.ECB = ECB
    modes_mod.__all__ = ["CBC", "ECB"]

    ciphers.Cipher = Cipher
    ciphers.algorithms = algos
    ciphers.modes = modes_mod
    ciphers.__all__ = ["Cipher", "algorithms", "modes"]

    primitives.ciphers = ciphers
    backends.default_backend = default_backend

    hazmat.backends = backends
    hazmat.primitives = primitives

    root.hazmat = hazmat
    root.__version__ = _SHIM_VERSION
    root.__all__ = ["hazmat"]


def _real_usable() -> bool:
    """真 cryptography 不仅要能导入，还要真的能跑（Rust 绑定加载 + 一次 AES 加密）。"""
    try:
        from cryptography.hazmat.primitives.ciphers import (
            Cipher as _C,
            algorithms as _A,
            modes as _M,
        )

        ctx = _C(_A.AES(b"\x00" * 16), _M.CBC(b"\x00" * 16)).encryptor()
        blob = ctx.update(b"\x00" * 16) + ctx.finalize()
        return isinstance(blob, bytes) and len(blob) == 16
    except BaseException:
        return False


def install(mode: str | None = None) -> str:
    """按策略决定是否接管；返回一句可打印的说明。"""
    mode = (mode or os.environ.get("DOCUMENT_PARSER_CRYPTO_SHIM") or "auto").strip().lower()
    if mode == "never":
        return "cryptography 替身：never → 保持原生模块"
    if mode in ("", "auto") and _real_usable():
        return "cryptography 替身：auto → 原生模块可用，不接管"
    # 真模块导入失败时会留下残缺的 sys.modules 条目，先清干净再接管
    for name in [k for k in list(sys.modules) if k == _TARGET or k.startswith(_TARGET + ".")]:
        del sys.modules[name]
    _register()
    return f"cryptography 替身：已接管（{_SHIM_VERSION}，策略 {mode or 'auto'}）"


# --------------------------------------------------------------------------- #
# 自测：python3 cryptography_compat.py
# --------------------------------------------------------------------------- #

_SELF_TEST = [
    # key, iv, 明文（32 字节），密文（由 LibreSSL 的 openssl enc -aes-*-cbc -nopad 生成）
    (
        "000102030405060708090a0b0c0d0e0f",
        "101112131415161718191a1b1c1d1e1f",
        "eb9e5ba41b902db8252982aa1a23f4be916765b29ca3a2e2728e432e670f496d",
    ),
    (
        "000102030405060708090a0b0c0d0e0f1011121314151617",
        "101112131415161718191a1b1c1d1e1f",
        "93c788f330932c697cd70aa68bd01a8264395b45213b08ad5769532ccd05187d",
    ),
    (
        "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
        "101112131415161718191a1b1c1d1e1f",
        "879adb94b99e35f6f6d9680548bb71d1afefd5df6a649b8544b947361abb1e36",
    ),
]


def _self_test() -> int:
    plain = b"0123456789abcdef0123456789abcdef"
    iv = bytes.fromhex("101112131415161718191a1b1c1d1e1f")
    failures = 0

    assert _SBOX[0x00] == 0x63, "S 盒生成错误"
    print(f"  表生成 OK：S[0x00]=0x{_SBOX[0x00]:02x}  R[S[0x63]]={_RSBOX[0x63]:02x}")

    for key_hex, _, ct_hex in _SELF_TEST:
        key, ct = bytes.fromhex(key_hex), bytes.fromhex(ct_hex)
        got = Cipher(AES(key), CBC(iv)).encryptor()
        enc = got.update(plain) + got.finalize()
        dec = Cipher(AES(key), CBC(iv)).decryptor().update(enc)
        ok = enc == ct and dec == plain
        failures += 0 if ok else 1
        print(
            f"  AES-{len(key) * 8:<3d} CBC  "
            f"{'与 openssl 一致' if enc == ct else '密文不一致！'}  "
            f"{'解密回原文' if dec == plain else '解密失败！'}"
        )

    ecb = Cipher(AES(bytes(16)), ECB()).encryptor()
    assert len(ecb.update(bytes(16))) == 16, "ECB 不可用"
    print("  ECB 可用")

    ctx = Cipher(AES(bytes(16)), CBC(iv)).decryptor()
    ctx.update(b"\x00" * 15)
    try:
        ctx.finalize()
        raise AssertionError("非整块数据应当报错")
    except ValueError:
        print("  非整块输入按预期报错")

    try:
        Cipher(object(), object()).encryptor()
        raise AssertionError("未知算法应当明确报错")
    except NotImplementedError:
        print("  未知算法按预期明确报错（不静默算错）")

    print("自测通过" if not failures else f"自测失败：{failures} 项")
    return failures


if __name__ == "__main__":
    print("===== cryptography_compat 自测 =====")
    raise SystemExit(1 if _self_test() else 0)
else:
    install()
