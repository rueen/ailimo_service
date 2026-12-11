/**
 * 设备时间段可用性校验（公共模块）
 *
 * 此前 H5 端与管理端各有一份实现，签名与行为不一致（H5 版接收 transaction，
 * 管理端版接收 excludeReservationId），修改规则时必须同时改两处，极易漏改。
 * 现统一到本模块，两端共用同一实现。
 *
 * 并发说明：
 *   本校验是"先查后写"的乐观判断，本身不能防止并发冲突。
 *   调用方必须在同一事务内先对 equipment 行加悲观锁
 *   （findByPk(equipmentId, { transaction, lock: transaction.LOCK.UPDATE })），
 *   把同一设备的可用性校验与订单写入串行化，否则两个请求可能同时通过校验。
 */
const db = require('../../models');
const { Op } = require('sequelize');
const logger = require('../../config/logger');

/** 占用时间段的状态：待审核、进行中 */
const OCCUPYING_STATUS = [0, 1];

/**
 * 检查设备在指定时间段是否可用
 *
 * 入参必须是已校验的时间段数组。空数组或非数组一律视为调用方传入了无效数据，
 * 直接抛错而不是返回"可用"——否则脏数据会静默通过审核，造成时段被重复占用。
 *
 * @param {Number} equipmentId - 设备ID
 * @param {Array<String>} timeSlots - 时间段数组，格式：["2026-01-22 09:00-10:00", ...]
 * @param {Object} [options]
 * @param {Number} [options.excludeReservationId] - 需要排除的订单ID（编辑订单时传入，避免与自己冲突）
 * @param {Object} [options.transaction] - 事务（应与设备行锁处于同一事务）
 * @returns {Promise<Boolean>} 是否可用
 */
const checkEquipmentAvailability = async (equipmentId, timeSlots, options = {}) => {
  const { excludeReservationId = null, transaction = null } = options;

  try {
    if (!Array.isArray(timeSlots)) {
      throw new Error('时间段数据格式错误，无法校验设备可用性');
    }
    if (timeSlots.length === 0) {
      throw new Error('时间段为空，无法校验设备可用性');
    }

    const where = {
      equipment_id: equipmentId,
      status: { [Op.in]: OCCUPYING_STATUS }
    };
    if (excludeReservationId) {
      where.id = { [Op.ne]: excludeReservationId };
    }

    const existingReservations = await db.EquipmentReservation.findAll({
      where,
      attributes: ['time_slots'],
      transaction
    });

    const bookedSlots = new Set();
    existingReservations.forEach(reservation => {
      const slots = reservation.time_slots;
      if (Array.isArray(slots)) {
        slots.forEach(slot => bookedSlots.add(slot));
      }
    });

    return !timeSlots.some(slot => bookedSlots.has(slot));
  } catch (err) {
    logger.error(`Check equipment availability failed: ${err.message}`);
    throw err;
  }
};

module.exports = {
  OCCUPYING_STATUS,
  checkEquipmentAvailability
};
