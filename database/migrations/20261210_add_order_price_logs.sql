/**
 * 订单价格日志表（调价审计）
 * 日期: 2026-12-10
 *
 * 记录订单价格的每一次变化：下单定价、手动调价、取消调价、重新计算。
 * 三个计价业务（设备预约 / 实验代操作 / 动物订购）共用，通过 order_type + order_id 区分。
 * 日志只增不改，不提供修改/删除接口。
 */

CREATE TABLE IF NOT EXISTS `order_price_logs` (
  `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '日志ID',
  `order_type` VARCHAR(20) NOT NULL COMMENT '业务类型：equipment-设备预约 experiment-实验代操作 animal-动物订购',
  `order_id` INT UNSIGNED NOT NULL COMMENT '订单ID',
  `order_sn` VARCHAR(20) DEFAULT NULL COMMENT '订单号（冗余，便于检索）',
  `action` VARCHAR(20) NOT NULL COMMENT '操作类型：create-下单定价 adjust-手动调价 clear_adjust-取消调价 recalculate-重新计算 update_reason-修改调价说明',
  `before_amount` DECIMAL(10,2) DEFAULT NULL COMMENT '变更前订单金额',
  `after_amount` DECIMAL(10,2) DEFAULT NULL COMMENT '变更后订单金额',
  `before_snapshot` JSON DEFAULT NULL COMMENT '变更前价格快照（unit_price/original_amount/discount_rate/calculated_amount/manual_amount/amount）',
  `after_snapshot` JSON NOT NULL COMMENT '变更后价格快照',
  `description` VARCHAR(500) DEFAULT NULL COMMENT '变更说明（系统生成）',
  `reason` VARCHAR(200) DEFAULT NULL COMMENT '调价原因（管理员填写的调价说明）',
  `operator_type` TINYINT NOT NULL COMMENT '操作人类型：0-用户 1-管理员',
  `operator_id` INT UNSIGNED DEFAULT NULL COMMENT '操作人ID',
  `operator_name` VARCHAR(50) DEFAULT NULL COMMENT '操作人名称（快照）',
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  INDEX `idx_order` (`order_type`, `order_id`),
  INDEX `idx_order_sn` (`order_sn`),
  INDEX `idx_operator` (`operator_type`, `operator_id`),
  INDEX `idx_action` (`action`),
  INDEX `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单价格日志表（调价审计）';
