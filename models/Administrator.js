/**
 * 管理员模型
 *
 * 采用软删除（paranoid）：administrators 是多张业务表的审计主体，
 * users / equipment_reservations / cage_reservations / experiment_operations /
 * animal_orders / reagent_orders 都通过 audit_by 指向它。
 * 物理删除会因外键约束而失败，置空 audit_by 又会丢失审计线索，
 * 因此删除只写 deleted_at，行本身保留。
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Administrator = sequelize.define('Administrator', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '管理员ID'
    },
    username: {
      type: DataTypes.STRING(50),
      allowNull: false,
      unique: true,
      comment: '用户名'
    },
    password: {
      type: DataTypes.STRING(255),
      allowNull: false,
      comment: '密码（bcrypt加密）'
    },
    remark: {
      type: DataTypes.STRING(200),
      comment: '备注'
    },
    role_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      comment: '角色ID'
    },
    status: {
      type: DataTypes.TINYINT,
      defaultValue: 1,
      comment: '状态：0-禁用 1-启用'
    },
    last_login_time: {
      type: DataTypes.DATE,
      comment: '最后登录时间'
    },
    last_login_ip: {
      type: DataTypes.STRING(50),
      comment: '最后登录IP'
    },
    deleted_at: {
      type: DataTypes.DATE,
      allowNull: true,
      comment: '删除时间，NULL 表示未删除'
    }
  }, {
    tableName: 'administrators',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    // 软删除：destroy() 只写 deleted_at，行保留，audit_by 关联仍然有效
    paranoid: true,
    deletedAt: 'deleted_at',
    indexes: [
      { fields: ['username'] },
      { fields: ['role_id'] }
    ],
    comment: '管理员表'
  });

  return Administrator;
};
