/**
 * 用户折扣变更日志表
 * 日期: 2026-12-11
 *
 * 背景：订单表只保存折扣快照，可以证明"这一单按几折计费"，
 *       但无法追溯"这个折扣是谁在什么时候设置的"。
 *       本表记录折扣调整动作本身，与订单价格日志互补。
 *
 * 说明：历史折扣变更无法补录，本表从上线之日起生效。
 */

CREATE TABLE IF NOT EXISTS `user_discount_logs` (
  `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '日志ID',
  `user_id` INT UNSIGNED NOT NULL COMMENT '用户ID',
  `business` VARCHAR(20) NOT NULL COMMENT '业务类型：equipment-设备预约 experiment-实验代操作 animal-动物订购',
  `before_rate` DECIMAL(5,2) DEFAULT NULL COMMENT '变更前折扣（%），NULL 表示此前无记录',
  `after_rate` DECIMAL(5,2) NOT NULL COMMENT '变更后折扣（%）',
  `operator_id` INT UNSIGNED DEFAULT NULL COMMENT '操作管理员ID',
  `operator_name` VARCHAR(50) DEFAULT NULL COMMENT '操作管理员名称（快照）',
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  INDEX `idx_user` (`user_id`),
  INDEX `idx_business` (`business`),
  INDEX `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户折扣变更日志表';
