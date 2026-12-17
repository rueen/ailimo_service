/**
 * 实验代操作价格功能
 * 日期: 2026-12-17
 *
 * 1. experiment_prices 价格目录（操作内容 + 动物类型）
 * 2. users.experiment_discount 实验代操作折扣
 * 3. experiment_time_slots 工作日/周末加班标准
 * 4. holidays 全局节假日例外（只存管理员调整过的日期）
 * 5. experiment_operations 操作费与加班费快照
 *
 * 说明：历史订单金额字段保持 NULL，不回填。加班标准不预填金额。
 */

-- 1. experiment_prices
CREATE TABLE IF NOT EXISTS `experiment_prices` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '价格ID',
  `operation_content_id` INT UNSIGNED NOT NULL COMMENT '操作内容ID',
  `animal_type_id` INT UNSIGNED NOT NULL COMMENT '动物类型ID',
  `price` DECIMAL(10,2) NULL DEFAULT NULL COMMENT '单价（元），NULL 表示询价',
  `min_quantity` INT UNSIGNED NULL DEFAULT NULL COMMENT '最低计费数量，NULL 表示不抬底',
  `unit_label` VARCHAR(20) NULL DEFAULT NULL COMMENT '展示用单位，不参与计算',
  `price_note` VARCHAR(200) NULL DEFAULT NULL COMMENT '价格备注，不参与自动计价',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_experiment_price_content_type` (`operation_content_id`, `animal_type_id`),
  KEY `idx_experiment_price_animal_type` (`animal_type_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='实验代操作价格表';

-- 2. users.experiment_discount
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'users'
  AND COLUMN_NAME = 'experiment_discount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE users ADD COLUMN experiment_discount DECIMAL(5,2) NOT NULL DEFAULT 100.00 COMMENT ''实验代操作折扣（%），100 表示无折扣，85 表示八五折'' AFTER animal_discount',
  'SELECT ''Column experiment_discount already exists in users'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. experiment_time_slots 加班字段（默认不计，不写示例单价）
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'experiment_time_slots'
  AND COLUMN_NAME = 'weekday_charge_type';

SET @sql = IF(@exist = 0,
  'ALTER TABLE experiment_time_slots
     ADD COLUMN weekday_charge_type TINYINT NOT NULL DEFAULT 0 COMMENT ''工作日加班：0不计 1按次 2按小时 3按次加小时'' AFTER description,
     ADD COLUMN weekday_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''工作日每次金额（元）'' AFTER weekday_charge_type,
     ADD COLUMN weekday_hourly_rate DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''工作日小时单价（元）'' AFTER weekday_fee,
     ADD COLUMN weekend_charge_type TINYINT NOT NULL DEFAULT 0 COMMENT ''周末加班：0不计 1按次 2按小时 3按次加小时'' AFTER weekday_hourly_rate,
     ADD COLUMN weekend_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''周末每次金额（元）'' AFTER weekend_charge_type,
     ADD COLUMN weekend_hourly_rate DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''周末小时单价（元）'' AFTER weekend_fee',
  'SELECT ''Overtime columns already exist in experiment_time_slots'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. holidays
CREATE TABLE IF NOT EXISTS `holidays` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '节假日ID',
  `date` DATE NOT NULL COMMENT '日期',
  `day_type` TINYINT NOT NULL COMMENT '类型：0休息（按周末加班） 1上班（按工作日加班）',
  `remark` VARCHAR(100) NULL DEFAULT NULL COMMENT '备注，如春节、国庆调休',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_holiday_date` (`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='节假日例外表';

-- 5. experiment_operations 价格快照
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'experiment_operations'
  AND COLUMN_NAME = 'amount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE experiment_operations
     ADD COLUMN unit_price DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''单价快照，NULL 表示下单时未定价'' AFTER quantity,
     ADD COLUMN billable_quantity INT UNSIGNED NULL DEFAULT NULL COMMENT ''计费数量 = max(动物数量, 最低计费数量)'' AFTER unit_price,
     ADD COLUMN original_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''原价 = 单价 × 计费数量'' AFTER billable_quantity,
     ADD COLUMN discount_rate DECIMAL(5,2) NULL DEFAULT NULL COMMENT ''折扣快照（%），100 表示无折扣'' AFTER original_amount,
     ADD COLUMN calculated_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''折后操作费'' AFTER discount_rate,
     ADD COLUMN manual_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''操作费调整金额，NULL 表示未调整'' AFTER calculated_amount,
     ADD COLUMN price_remark VARCHAR(200) NULL DEFAULT NULL COMMENT ''操作费调价说明'' AFTER manual_amount,
     ADD COLUMN overtime_detail JSON NULL DEFAULT NULL COMMENT ''加班费逐段快照'' AFTER price_remark,
     ADD COLUMN overtime_calculated DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''加班费计算金额，NULL 表示询价'' AFTER overtime_detail,
     ADD COLUMN overtime_manual_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''加班费调整金额，NULL 表示未调整'' AFTER overtime_calculated,
     ADD COLUMN overtime_remark VARCHAR(200) NULL DEFAULT NULL COMMENT ''加班费调整说明'' AFTER overtime_manual_amount,
     ADD COLUMN amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''最终金额 = 操作费最终值 + 加班费最终值'' AFTER overtime_remark',
  'SELECT ''Price columns already exist in experiment_operations'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
