/**
 * 节假日服务
 * 日历默认周末休息、工作日上班。这里只保存管理员调整过的日期。
 */
const db = require('../../models');
const logger = require('../../config/logger');
const { Op } = require('sequelize');
const pricingService = require('../common/pricingService');

/**
 * 校验日期格式
 * @param {String} date
 * @returns {String}
 */
const parseDate = (date) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    throw new Error('日期格式不正确');
  }
  return date;
};

/**
 * 查询某个月的例外日期
 * @param {Number|String} year
 * @param {Number|String} month
 * @returns {Promise<Array>}
 */
const getMonthHolidays = async (year, month) => {
  const y = Number(year);
  const m = Number(month);
  if (!y || m < 1 || m > 12) throw new Error('请选择正确的年月');
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const endDate = new Date(y, m, 0).getDate();
  const end = `${y}-${String(m).padStart(2, '0')}-${String(endDate).padStart(2, '0')}`;
  return db.Holiday.findAll({
    where: { date: { [Op.between]: [start, end] } },
    order: [['date', 'ASC']]
  });
};

/**
 * 调整某一天。与自然周相同的类型会删除记录，恢复默认。
 * @param {Object} data - { date, day_type, remark }
 * @returns {Promise<Object|null>}
 */
const saveHoliday = async (data) => {
  const date = parseDate(data.date);
  const weekend = pricingService.isWeekendDate(date);
  const requested = data.day_type === null || data.day_type === undefined || data.day_type === ''
    ? null
    : Number(data.day_type);
  if (requested !== null && requested !== 0 && requested !== 1) {
    throw new Error('日期类型不正确');
  }
  const isDefault = requested === null || (weekend && requested === 0) || (!weekend && requested === 1);
  const existing = await db.Holiday.findOne({ where: { date } });
  if (isDefault) {
    if (existing) await existing.destroy();
    logger.info(`Holiday restored to default: date=${date}`);
    return null;
  }
  const remark = data.remark ? String(data.remark).trim().slice(0, 100) : null;
  if (existing) {
    await existing.update({ day_type: requested, remark });
    return existing;
  }
  return db.Holiday.create({ date, day_type: requested, remark });
};

module.exports = {
  getMonthHolidays,
  saveHoliday
};
