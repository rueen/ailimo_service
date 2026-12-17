/**
 * 节假日控制器
 */
const holidayService = require('../../services/admin/holidayService');
const { response } = require('../../utils');

/**
 * 获取某个月的节假日例外
 */
const getMonthHolidays = async (req, res, next) => {
  try {
    const list = await holidayService.getMonthHolidays(req.query.year, req.query.month);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 调整某一天的休息或上班
 */
const saveHoliday = async (req, res, next) => {
  try {
    const holiday = await holidayService.saveHoliday(req.body);
    return response.success(res, holiday, '保存成功');
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getMonthHolidays,
  saveHoliday
};
