/**
 * 金额工具
 * 所有金额计算统一转换为“分”（整数）进行，避免浮点误差
 */

/**
 * 元 -> 分
 * @param {Number|String} yuan
 * @returns {Number}
 */
const toCents = (yuan) => Math.round(Number(yuan) * 100);

/**
 * 分 -> 元（保留两位小数的 Number）
 * @param {Number} cents
 * @returns {Number}
 */
const fromCents = (cents) => Math.round(cents) / 100;

/**
 * 判断是否为空值（null / undefined / 空字符串）
 * @param {*} value
 * @returns {Boolean}
 */
const isBlank = (value) => value === null || value === undefined || value === '';

/**
 * 解析金额输入：空值返回 null；非法值抛错
 * @param {*} value - 输入值
 * @param {String} label - 字段名称（用于错误提示）
 * @returns {Number|null}
 */
const parseAmount = (value, label = '金额') => {
  if (isBlank(value)) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label}必须是大于等于 0 的数字`);
  }
  if (num > 99999999.99) {
    throw new Error(`${label}超出范围`);
  }
  return fromCents(toCents(num));
};

/**
 * 解析折扣输入（百分比，0-100）：空值返回 null；非法值抛错
 * @param {*} value - 输入值
 * @param {String} label - 字段名称（用于错误提示）
 * @returns {Number|null}
 */
const parseDiscount = (value, label = '折扣') => {
  if (isBlank(value)) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new Error(`${label}必须在 0-100 之间`);
  }
  return Math.round(num * 100) / 100;
};

module.exports = {
  toCents,
  fromCents,
  isBlank,
  parseAmount,
  parseDiscount
};
