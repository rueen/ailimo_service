/**
 * 用户端订单控制器
 */
const orderService = require('../../services/h5/orderService');
const { response } = require('../../utils');

// ==================== 订单提交 ====================

/**
 * 提交设备预约订单
 */
const createEquipmentReservation = async (req, res, next) => {
  try {
    const reservation = await orderService.createEquipmentReservation(req.userId, req.body);
    return response.success(res, reservation, '提交成功，请等待审核');
  } catch (err) {
    next(err);
  }
};

/**
 * 设备预约报价（下单前预估价格）
 */
const quoteEquipmentReservation = async (req, res, next) => {
  try {
    const quote = await orderService.quoteEquipmentReservation(req.userId, req.body);
    return response.success(res, quote);
  } catch (err) {
    next(err);
  }
};

/**
 * 提交笼位预约订单
 */
const createCageReservation = async (req, res, next) => {
  try {
    const reservation = await orderService.createCageReservation(req.userId, req.body);
    return response.success(res, reservation, '提交成功，请等待审核');
  } catch (err) {
    next(err);
  }
};

/**
 * 提交实验代操作订单
 */
const createExperimentOperation = async (req, res, next) => {
  try {
    const operation = await orderService.createExperimentOperation(req.userId, req.body);
    return response.success(res, operation, '提交成功，请等待审核');
  } catch (err) {
    next(err);
  }
};

/**
 * 实验代操作报价
 */
const quoteExperimentOperation = async (req, res, next) => {
  try {
    const quote = await orderService.quoteExperimentOperation(req.userId, req.body);
    return response.success(res, quote);
  } catch (err) {
    next(err);
  }
};

/**
 * 动物订购报价（下单前预估价格）
 */
const quoteAnimalOrder = async (req, res, next) => {
  try {
    const quote = await orderService.quoteAnimalOrder(req.userId, req.body);
    return response.success(res, quote);
  } catch (err) {
    next(err);
  }
};

/**
 * 提交动物订购订单
 */
const createAnimalOrder = async (req, res, next) => {
  try {
    const order = await orderService.createAnimalOrder(req.userId, req.body);
    return response.success(res, order, '提交成功，请等待审核');
  } catch (err) {
    next(err);
  }
};

/**
 * 提交试剂耗材订购订单
 */
const createReagentOrder = async (req, res, next) => {
  try {
    const order = await orderService.createReagentOrder(req.userId, req.body);
    return response.success(res, order, '提交成功，请等待审核');
  } catch (err) {
    next(err);
  }
};

// ==================== 订单查询 ====================

/**
 * 获取我的订单列表
 */
const getMyOrders = async (req, res, next) => {
  try {
    const result = await orderService.getMyOrders(req.userId, req.query);
    return response.paginate(
      res,
      result.list,
      result.total,
      result.page,
      result.page_size
    );
  } catch (err) {
    next(err);
  }
};

/**
 * 获取订单详情
 */
const getOrderDetail = async (req, res, next) => {
  try {
    const { type, id } = req.params;
    const order = await orderService.getOrderDetail(req.userId, type, id);
    return response.success(res, order);
  } catch (err) {
    next(err);
  }
};

// ==================== 案例和公司信息 ====================

/**
 * 获取案例列表
 */
const getCaseList = async (req, res, next) => {
  try {
    const { page, page_size, project_name, project_summary } = req.query;
    const result = await orderService.getCaseList({
      page,
      page_size,
      project_name,
      project_summary
    });
    return response.success(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取案例详情
 */
const getCaseDetail = async (req, res, next) => {
  try {
    const caseItem = await orderService.getCaseDetail(req.params.id);
    return response.success(res, caseItem);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取公司信息
 */
const getCompanyInfo = async (req, res, next) => {
  try {
    const info = await orderService.getCompanyInfo();
    return response.success(res, info);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取价格表文件
 * 从公司配置中获取价格表URL，请求OSS并返回文件二进制流
 */
const getPriceList = async (req, res, next) => {
  try {
    const axios = require('axios');
    const { url } = await orderService.getPriceList();
    
    // 请求OSS获取文件
    const ossResponse = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 30000 // 30秒超时
    });
    
    // 设置响应头
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="price_list.xlsx"');
    
    // 返回二进制数据
    return res.send(ossResponse.data);
  } catch (err) {
    if (err.message === '价格表未配置') {
      return response.error(res, '价格表未配置', 404);
    }
    if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
      return response.error(res, '获取价格表超时，请稍后重试', 504);
    }
    next(err);
  }
};

// ==================== 时间段查询 ====================

/**
 * 获取设备预约时间段列表
 */
const getEquipmentTimeSlots = async (req, res, next) => {
  try {
    const slots = await orderService.getEquipmentTimeSlots();
    return response.success(res, slots);
  } catch (err) {
    next(err);
  }
};


/**
 * 获取实验代操作时间段列表
 */
const getExperimentTimeSlots = async (req, res, next) => {
  try {
    const slots = await orderService.getExperimentTimeSlots();
    return response.success(res, slots);
  } catch (err) {
    next(err);
  }
};

// ==================== 基础数据查询 ====================

/**
 * 获取设备列表（无需登录，无分页）
 */
const getEquipmentList = async (req, res, next) => {
  try {
    const { name } = req.query;
    const list = await orderService.getEquipmentList(name);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取设备详情（无需登录）
 */
const getEquipmentDetail = async (req, res, next) => {
  try {
    const { id } = req.params;
    const equipment = await orderService.getEquipmentDetail(id);
    return response.success(res, equipment);
  } catch (err) {
    next(err);
  }
};

/**
 * 查询设备可用时间段
 */
const getEquipmentAvailableSlots = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { date } = req.query;
    const slots = await orderService.getEquipmentAvailableSlots(id, date);
    return response.success(res, slots);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取笼位列表
 */
const getCageList = async (req, res, next) => {
  try {
    const list = await orderService.getCageList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 根据动物类型获取环境类型选项
 */
const getEnvironmentsByAnimalType = async (req, res, next) => {
  try {
    const { animal_type_id } = req.query;
    
    if (!animal_type_id) {
      return response.badRequest(res, '动物类型ID不能为空');
    }
    
    const environments = await orderService.getEnvironmentsByAnimalType(animal_type_id);
    return response.success(res, environments);
  } catch (err) {
    next(err);
  }
};

/**
 * 根据动物类型和环境类型获取房间选项
 */
const getRoomsByAnimalTypeAndEnvironment = async (req, res, next) => {
  try {
    const { animal_type_id, environment_id } = req.query;
    
    if (!animal_type_id) {
      return response.badRequest(res, '动物类型ID不能为空');
    }
    if (!environment_id) {
      return response.badRequest(res, '环境类型ID不能为空');
    }
    
    const rooms = await orderService.getRoomsByAnimalTypeAndEnvironment(animal_type_id, environment_id);
    return response.success(res, rooms);
  } catch (err) {
    next(err);
  }
};

/**
 * 查询笼位剩余可用数量
 */
const getCageAvailableQuantity = async (req, res, next) => {
  try {
    const { animal_type_id, environment_id, room_id, start_date, end_date, exclude_reservation_id } = req.query;
    
    if (!animal_type_id) {
      return response.badRequest(res, '动物类型ID不能为空');
    }
    if (!environment_id) {
      return response.badRequest(res, '环境ID不能为空');
    }
    if (!room_id) {
      return response.badRequest(res, '房间ID不能为空');
    }
    if (!start_date) {
      return response.badRequest(res, '开始日期不能为空');
    }
    
    const result = await orderService.getCageAvailableQuantity({
      animal_type_id,
      environment_id,
      room_id,
      start_date,
      end_date: end_date || null,
      exclude_reservation_id: exclude_reservation_id ? parseInt(exclude_reservation_id) : null
    });
    return response.success(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取操作内容列表
 */
const getOperationContentList = async (req, res, next) => {
  try {
    const list = await orderService.getOperationContentList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取动物品牌列表
 */
const getAnimalBrandList = async (req, res, next) => {
  try {
    const list = await orderService.getAnimalBrandList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取动物品系列表
 */
const getAnimalVarietyList = async (req, res, next) => {
  try {
    const { brand_id } = req.query;
    const list = await orderService.getAnimalVarietyList(brand_id);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取动物规格列表
 */
const getAnimalSpecificationList = async (req, res, next) => {
  try {
    const list = await orderService.getAnimalSpecificationList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取动物需求列表
 */
const getAnimalRequirementList = async (req, res, next) => {
  try {
    const list = await orderService.getAnimalRequirementList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};


/**
 * 获取组织机构列表
 */
const getOrganizationList = async (req, res, next) => {
  try {
    const list = await orderService.getOrganizationList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取学院列表
 */
const getDepartmentList = async (req, res, next) => {
  try {
    const { organization_id } = req.query;
    const list = await orderService.getDepartmentList(organization_id);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取课题组列表
 */
const getResearchGroupList = async (req, res, next) => {
  try {
    const { department_id } = req.query;
    const list = await orderService.getResearchGroupList(department_id);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取环境类型列表
 */
const getEnvironmentTypeList = async (req, res, next) => {
  try {
    const list = await orderService.getEnvironmentTypeList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取动物类型列表
 */
const getAnimalTypeList = async (req, res, next) => {
  try {
    const list = await orderService.getAnimalTypeList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取笼位用途列表
 */
const getCagePurposeList = async (req, res, next) => {
  try {
    const list = await orderService.getCagePurposeList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取房间列表
 */
const getCageRoomList = async (req, res, next) => {
  try {
    const list = await orderService.getCageRoomList();
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取提前预约天数配置
 */
const getAdvanceDaysConfigs = async (req, res, next) => {
  try {
    const configs = await orderService.getAdvanceDaysConfigs();
    return response.success(res, configs);
  } catch (err) {
    next(err);
  }
};

module.exports = {
  // 订单提交
  createEquipmentReservation,
  quoteEquipmentReservation,
  createCageReservation,
  createExperimentOperation,
  quoteExperimentOperation,
  quoteAnimalOrder,
  createAnimalOrder,
  createReagentOrder,
  
  // 订单查询
  getMyOrders,
  getOrderDetail,
  
  // 案例和公司信息
  getCaseList,
  getCaseDetail,
  getCompanyInfo,
  getPriceList,
  
  // 时间段
  getEquipmentTimeSlots,
  getExperimentTimeSlots,
  
  // 基础数据
  getEquipmentList,
  getEquipmentDetail,
  getEquipmentAvailableSlots,
  getCageList,
  getEnvironmentsByAnimalType,
  getRoomsByAnimalTypeAndEnvironment,
  getCageAvailableQuantity,
  getOperationContentList,
  getAnimalBrandList,
  getAnimalVarietyList,
  getAnimalSpecificationList,
  getAnimalRequirementList,
  getOrganizationList,
  getDepartmentList,
  getResearchGroupList,
  getEnvironmentTypeList,
  getAnimalTypeList,
  getCagePurposeList,
  getCageRoomList,
  
  // 系统配置
  getAdvanceDaysConfigs
};
