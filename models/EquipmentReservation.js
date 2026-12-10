/**
 * 设备预约订单模型
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const EquipmentReservation = sequelize.define('EquipmentReservation', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '订单ID'
    },
    order_sn: {
      type: DataTypes.STRING(20),
      allowNull: false,
      unique: true,
      comment: '订单号'
    },
    source: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      comment: '订单来源：0-用户创建 1-管理员创建'
    },
    created_by_admin_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      comment: '创建管理员ID（仅管理员创建时有值）'
    },
    equipment_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '设备ID'
    },
    user_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '预约用户ID'
    },
    time_slots: {
      type: DataTypes.JSON,
      allowNull: false,
      comment: '预约时间段数组（日期+时间段），格式：["2026-01-22 09:00-10:00", "2026-01-22 10:00-11:00", "2026-01-23 09:00-10:00"]，支持跨天预约'
    },
    // ---------- 价格快照（下单/改单时由服务端计算，不接受客户端直接写入） ----------
    unit_price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '单价快照（元/时间段），NULL 表示下单时设备未定价'
    },
    original_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '原价 = 单价 × 时间段数'
    },
    discount_rate: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: false,
      defaultValue: 100,
      comment: '折扣快照（%），100 表示无折扣'
    },
    calculated_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '系统计算金额 = 原价 × 折扣'
    },
    manual_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '管理员手动调整金额，NULL 表示未调整'
    },
    amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '订单金额（最终），有手动调整金额时取手动金额，否则取系统计算金额'
    },
    price_remark: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: '调价说明（仅管理端可见）'
    },
    status: {
      type: DataTypes.TINYINT,
      defaultValue: 0,
      comment: '状态：0-待审核 1-进行中 2-已拒绝 3-已完成 4-已取消'
    },
    remark: {
      type: DataTypes.STRING(500),
      comment: '备注'
    },
    handler_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      comment: '负责人ID'
    },
    reject_reason: {
      type: DataTypes.STRING(500),
      comment: '拒绝原因'
    },
    audit_time: {
      type: DataTypes.DATE,
      comment: '审核时间'
    },
    audit_by: {
      type: DataTypes.INTEGER.UNSIGNED,
      comment: '审核人ID'
    },
    completed_time: {
      type: DataTypes.DATE,
      comment: '完成时间'
    },
    cancel_time: {
      type: DataTypes.DATE,
      comment: '取消时间'
    }
  }, {
    tableName: 'equipment_reservations',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['order_sn'], unique: true },
      { fields: ['equipment_id'] },
      { fields: ['user_id'] },
      { fields: ['status'] },
      { fields: ['source'] },
      { fields: ['created_by_admin_id'] }
    ],
    comment: '设备预约订单表'
  });

  return EquipmentReservation;
};
