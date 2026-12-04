import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import "../models/bid.model.js";
import "../models/city.model.js";
import User from "../models/user.model.js";
import Statistic from "../models/statistic.model.js";
import Vehicle from "../models/vehicle.model.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SEEDS_DIR = path.resolve(__dirname, "../seeds");
const BACKUP_DIR = path.resolve(__dirname, "../../backups/backup-2026-07-29-12-57-07");

const resolveSeedFile = (seedName, backupName) => {
  const seedPath = path.join(SEEDS_DIR, seedName);
  if (fs.existsSync(seedPath)) return seedPath;
  const backupPath = path.join(BACKUP_DIR, backupName);
  if (fs.existsSync(backupPath)) return backupPath;
  return null;
};

const connectDB = async () => {
  try {
    let uri = (process.env.MONGODB_URI || "").trim();
    if (!uri) {
      throw new Error("MONGODB_URI environment variable is missing or empty. Please set MONGODB_URI in Railway Variables.");
    }

    const targetDb = process.env.DB_NAME || "Auction";
    const connectionInstance = await mongoose.connect(uri, {
      dbName: targetDb,
    });
    console.log(`✅ MongoDB Connected successfully! Host: ${connectionInstance.connection.host}, Database: ${connectionInstance.connection.db?.databaseName || targetDb}`);

    // Auto-seed or verify admin account: Admin@admin.com / Admin@1234
    try {
      const adminEmail = "Admin@admin.com";
      const existingAdmin = await User.findOne({
        email: { $regex: new RegExp(`^${adminEmail}$`, "i") }
      });
      if (!existingAdmin) {
        // Plaintext here: userSchema.pre("save") automatically hashes it with bcrypt 10 rounds
        await User.create({
          firstName: "Rule7",
          lastname: "Admin",
          email: adminEmail,
          password: "Admin@1234",
          position: "Administrator",
          company: "Rule 7 Media",
          country: "Australia",
          userType: "admin",
          paymentVerified: true,
        });
        console.log("✅ Admin user (Admin@admin.com) auto-seeded in database!");
      } else {
        const isMatch = await bcrypt.compare("Admin@1234", existingAdmin.password);
        if (!isMatch) {
          existingAdmin.password = "Admin@1234";
          existingAdmin.userType = "admin";
          await existingAdmin.save();
          console.log("✅ Admin password synchronized to Admin@1234 in database!");
        } else if (existingAdmin.userType !== "admin") {
          existingAdmin.userType = "admin";
          await existingAdmin.save();
          console.log("✅ Admin user updated to admin role in database!");
        }
      }
    } catch (seedErr) {
      console.warn("⚠️ Admin auto-seed check notice:", seedErr.message);
    }

    // Auto-seed explainer videos (Statistics) from backup if collection is empty
    try {
      const statsCount = await Statistic.countDocuments();
      if (statsCount === 0) {
        const statsFile = resolveSeedFile("statistics.seed.json", "statistics.json");
        if (statsFile) {
          const rawStats = JSON.parse(fs.readFileSync(statsFile, "utf-8"));
          if (Array.isArray(rawStats) && rawStats.length > 0) {
            const sanitizedStats = rawStats.map((doc) => ({
              videoType: doc.videoType,
              sources: (doc.sources || []).map((s) => ({
                url: (s.url || []).map((u) => (typeof u === "string" ? u.trim() : u)).filter(Boolean),
                description: s.description || "Explainer Video",
                type: s.type || "external",
                language: s.language || "en",
              })),
            }));
            await Statistic.insertMany(sanitizedStats, { ordered: false });
            console.log(`✅ Auto-seeded ${sanitizedStats.length} explainer videos into Statistics collection!`);
          }
        }
      } else {
        // Clean up duplicate video entry that had a raw URL as its description
        await Statistic.deleteMany({
          "sources.description": "https://www.youtube.com/watch?v=WWIeGByBfSw",
        });
      }
    } catch (statsSeedErr) {
      console.warn("⚠️ Statistics auto-seed notice:", statsSeedErr.message);
    }

    // Auto-seed approved vehicle catalog from backup if collection is empty
    try {
      // Ensure registrationPlate unique index is sparse so catalog vehicles without plates don't collide on null
      try {
        const indexes = await Vehicle.collection.indexes();
        const plateIdx = indexes.find((idx) => idx.name === "registrationPlate_1");
        if (plateIdx && !plateIdx.sparse) {
          await Vehicle.collection.dropIndex("registrationPlate_1");
          await Vehicle.collection.createIndex({ registrationPlate: 1 }, { unique: true, sparse: true });
          console.log("✅ Recreated Vehicle registrationPlate_1 index as sparse unique.");
        }
      } catch (idxErr) {
        // Ignore if collection or index does not exist yet
      }

      const vehiclesCount = await Vehicle.countDocuments();
      if (vehiclesCount === 0) {
        const vehiclesFile = resolveSeedFile("vehicles.seed.json", "vehicles.json");
        if (vehiclesFile) {
          const rawVehicles = JSON.parse(fs.readFileSync(vehiclesFile, "utf-8"));
          const adminUser = await User.findOne({ userType: "admin" }).select("_id").lean();
          const fallbackOwnerId = adminUser?._id || new mongoose.Types.ObjectId();

          if (Array.isArray(rawVehicles) && rawVehicles.length > 0) {
            const sanitizedVehicles = rawVehicles.map((v) => {
              const doc = {
                country: v.country || "Australia",
                vehicle: v.vehicle || "Van",
                yearOfManufacture: Number(v.yearOfManufacture) || 2024,
                manufacturer: v.manufacturer || "Unknown",
                model: v.model || "Standard",
                dimensions: {
                  length: Number(v.dimensions?.length) || 0,
                  width: Number(v.dimensions?.width) || 0,
                  height: Number(v.dimensions?.height) || 0,
                  wheelbase: Number(v.dimensions?.wheelbase) || 0,
                  curbWeight: String(v.dimensions?.curbWeight ?? 0),
                  engineSize: String(v.dimensions?.engineSize ?? ""),
                  cabwidth: Number(v.dimensions?.cabwidth) || 0,
                  cabheight: Number(v.dimensions?.cabheight) || 0,
                  bonnetwidth: Number(v.dimensions?.bonnetwidth) || 0,
                  bonnetLength: Number(v.dimensions?.bonnetLength) || 0,
                },
                images: Array.isArray(v.images)
                  ? v.images.map((img) =>
                      typeof img === "string" ? img.replace(/^http:\/\//i, "https://") : img
                    )
                  : [],
                isApproved: v.isApproved !== false,
                addedBy: fallbackOwnerId,
              };
              if (v.registrationPlate && String(v.registrationPlate).trim()) {
                doc.registrationPlate = String(v.registrationPlate).trim().toUpperCase();
              }
              if (v.dailyMileage !== undefined && v.dailyMileage !== null) {
                doc.dailyMileage = Number(v.dailyMileage) || 0;
              }
              return doc;
            });
            await Vehicle.insertMany(sanitizedVehicles, { ordered: false });
            console.log(`✅ Auto-seeded ${sanitizedVehicles.length} approved vehicles into Vehicle catalog!`);
          }
        }
      }
    } catch (vehSeedErr) {
      console.warn("⚠️ Vehicles auto-seed notice:", vehSeedErr.message);
    }

    return connectionInstance;
  } catch (error) {
    console.error("❌ MongoDB Connection Error:", error.message);
    throw error;
  }
};

export default connectDB;
