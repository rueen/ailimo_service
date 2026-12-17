/**
 * 实验代操作订单模型
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const ExperimentOperation = sequelize.define('ExperimentOperation', {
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
    operation_content_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '操作内容ID'
    },
    animal_type_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '动物类型ID'
    },
    quantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      comment: '动物数量'
    },
    unit_price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '单价快照，NULL 表示下单时未定价'
    },
    billable_quantity: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      comment: '计费数量 = max(动物数量, 最低计费数量)'
    },
    original_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '原价 = 单价 × 计费数量'
    },
    discount_rate: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      comment: '折扣快照（%），100 表示无折扣'
    },
    calculated_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '折后操作费'
    },
    manual_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '操作费调整金额，NULL 表示未调整'
    },
    price_remark: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: '操作费调价说明'
    },
    overtime_detail: {
      type: DataTypes.JSON,
      allowNull: true,
      comment: '加班费逐段快照'
    },
    overtime_calculated: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '加班费计算金额，NULL 表示询价'
    },
    overtime_manual_amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '加班费调整金额，NULL 表示未调整'
    },
    overtime_remark: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: '加班费调整说明'
    },
    amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '最终金额 = 操作费最终值 + 加班费最终值'
    },
    user_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '预约用户ID'
    },
    time_slots: {
      type: DataTypes.JSON,
      allowNull: false,
      comment: '预约时间段数组（日期+时间段），格式：["2026-01-22 09:00-12:00", "2026-01-22 13:00-18:00", "2026-01-23 09:00-12:00"]，支持跨天预约'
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
    tableName: 'experiment_operations',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['order_sn'], unique: true },
      { fields: ['operation_content_id'] },
      { fields: ['user_id'] },
      { fields: ['status'] },
      { fields: ['source'] },
      { fields: ['created_by_admin_id'] }
    ],
    comment: '实验代操作订单表'
  });

  return ExperimentOperation;
};
