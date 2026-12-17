/**
 * 实验代操作时间段模型
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const ExperimentTimeSlot = sequelize.define('ExperimentTimeSlot', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '时间段ID'
    },
    start_time: {
      type: DataTypes.TIME,
      allowNull: false,
      comment: '开始时间'
    },
    end_time: {
      type: DataTypes.TIME,
      allowNull: false,
      comment: '结束时间'
    },
    description: {
      type: DataTypes.STRING(200),
      comment: '描述/备注'
    },
    weekday_charge_type: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      comment: '工作日加班：0不计 1按次 2按小时 3按次加小时'
    },
    weekday_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '工作日每次金额（元）'
    },
    weekday_hourly_rate: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '工作日小时单价（元）'
    },
    weekend_charge_type: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      comment: '周末加班：0不计 1按次 2按小时 3按次加小时'
    },
    weekend_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '周末每次金额（元）'
    },
    weekend_hourly_rate: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '周末小时单价（元）'
    },
    status: {
      type: DataTypes.TINYINT,
      defaultValue: 1,
      comment: '状态：0-禁用 1-启用'
    },
    sort_order: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      comment: '排序'
    }
  }, {
    tableName: 'experiment_time_slots',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    comment: '实验代操作时间段表'
  });

  return ExperimentTimeSlot;
};
