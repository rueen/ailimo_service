/**
 * 设备预约时间段校验（H5 端与管理端共用）
 * 时间段格式："YYYY-MM-DD HH:MM-HH:MM"，例如 "2026-12-11 09:00-09:30"
 * 计费按时间段个数计算，因此必须保证格式严格一致且去重，
 * 否则 [""]、带空格的重复时段等会被多算钱，也无法与已占用时段正确比对。
 */

const SLOT_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}-\d{2}:\d{2}$/;

/**
 * 解析并校验时间段：格式校验 + 去重
 * @param {Array|String} timeSlots - 时间段数组或其 JSON 字符串
 * @param {Object} [options]
 * @param {Boolean} [options.allowEmpty=false] - 是否允许空数组（报价接口允许）
 * @returns {Array<String>} 去重后的时间段数组
 */
const parseEquipmentTimeSlots = (timeSlots, { allowEmpty = false } = {}) => {
  let slots = timeSlots;
  if (allowEmpty && (slots === undefined || slots === null)) {
    return [];
  }
  if (typeof slots === 'string') {
    try {
      slots = JSON.parse(slots);
    } catch (e) {
      throw new Error('时间段格式错误或为空');
    }
  }
  if (!Array.isArray(slots)) {
    throw new Error('时间段格式错误或为空');
  }
  if (slots.length === 0) {
    if (allowEmpty) return [];
    throw new Error('请选择预约时间段');
  }
  for (const slot of slots) {
    if (typeof slot !== 'string' || !SLOT_REGEX.test(slot)) {
      throw new Error(`时间段格式错误：${slot}，正确格式为 "YYYY-MM-DD HH:MM-HH:MM"`);
    }
  }
  return [...new Set(slots)];
};

module.exports = {
  parseEquipmentTimeSlots
};
