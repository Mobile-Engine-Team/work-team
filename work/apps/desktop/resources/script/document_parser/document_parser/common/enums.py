"""兼容 Python 3.10 的字符串枚举。"""

from enum import Enum


class StringEnum(str, Enum):
    """行为与 Python 3.11 ``StrEnum`` 一致的最小兼容实现。"""

    def __str__(self) -> str:
        return self.value
