import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  increment,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { useEffect, useState } from "react";
import {
  FlatList,
  RefreshControl,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from "react-native";

import CommentModal from "../../components/CommentModal";
import FeedPost from "../../components/FeedPost";
import PublishDialog from "../../components/PublishDialog";
import { db, storage } from "../../config/firebaseConfig";
import { useMoney } from "../../context/moneyContext";
import { getDeviceId } from "../../utils/getDeviceId";
import { getUserId } from "../../utils/getUserId";
import { updateGlobalData } from "../../utils/storage";

async function addMoneyToDevice(deviceId, amount) {
  if (!deviceId) return;
  const profileRef = doc(db, "profiles", deviceId);
  const profileSnap = await getDoc(profileRef);

  if (profileSnap.exists()) {
    const currentMoney =
      typeof profileSnap.data().money === "number"
        ? profileSnap.data().money
        : 0;
    await setDoc(profileRef, { money: currentMoney + amount }, { merge: true });
  } else {
    await setDoc(profileRef, { money: amount }, { merge: true });
  }

  const latestSnap = await getDoc(profileRef);
  if (latestSnap.exists()) {
    const latestMoney = latestSnap.data().money;
    await updateGlobalData({ money: latestMoney });
  }
}

export default function HomePage() {
  const { money, earn } = useMoney();
  const [deviceId, setDeviceId] = useState(null);
  const [userId, setUserId] = useState(null);
  const [posts, setPosts] = useState([]);
  const [myAvatarUrl, setMyAvatarUrl] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [publishVisible, setPublishVisible] = useState(false);
  const [commentVisible, setCommentVisible] = useState(false);
  const [selectedPost, setSelectedPost] = useState(null);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    let mounted = true;
    Promise.all([getDeviceId(), getUserId()]).then(
      ([resolvedDeviceId, resolvedUserId]) => {
        if (!mounted) return;
        setDeviceId(resolvedDeviceId);
        setUserId(resolvedUserId);
      },
    );

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    const profileRef = doc(db, "profiles", deviceId);
    const unsubscribe = onSnapshot(profileRef, (snapshot) => {
      if (!snapshot.exists()) {
        setMyAvatarUrl(null);
        return;
      }
      const profile = snapshot.data();
      setMyAvatarUrl(profile.avatarUrl ?? null);
    });

    return () => unsubscribe();
  }, [deviceId]);

  useEffect(() => {
    const feedQuery = query(
      collection(db, "chat"),
      orderBy("createdAt", "desc"),
    );
    const unsubscribe = onSnapshot(feedQuery, (snapshot) => {
      const nextPosts = [];
      snapshot.forEach((item) => {
        nextPosts.push({
          id: item.id,
          ...item.data(),
        });
      });
      setPosts(nextPosts);
    });

    return () => unsubscribe();
  }, []);

  const handlePublish = async (text, media) => {
    if (!deviceId || !userId) return;

    setPublishing(true);
    let currentStep = "開始發文";
    try {
      let mediaUrl;
      let imageUri;
      let videoUri;

      if (media?.url) {
        currentStep = "檢查媒體檔案";
        const maxMediaSize = 20 * 1024 * 1024;
        if (
          typeof media.fileSize === "number" &&
          media.fileSize > maxMediaSize
        ) {
          throw new Error("檔案太大，請選擇 20MB 以下的照片或影片");
        }

        if (media.url.startsWith("file")) {
          currentStep = "讀取本機檔案";
          const blob = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.onload = () => resolve(xhr.response);
            xhr.onerror = () => reject(new Error("檔案讀取失敗"));
            xhr.ontimeout = () => reject(new Error("讀取本機檔案逾時"));
            xhr.timeout = 20000;
            xhr.responseType = "blob";
            xhr.open("GET", media.url, true);
            xhr.send(null);
          });

          currentStep = "上傳媒體到雲端";
          const fileExt = media.type === "video" ? "mp4" : "jpg";
          const storageRef = ref(
            storage,
            `posts/${deviceId}_${Date.now()}.${fileExt}`,
          );
          const uploadResult = await Promise.race([
            uploadBytes(storageRef, blob),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("上傳逾時，請確認網路並重試")),
                45000,
              ),
            ),
          ]);
          mediaUrl = await getDownloadURL(uploadResult.ref);
        } else {
          mediaUrl = media.url;
        }

        if (media.type === "video") {
          videoUri = mediaUrl;
        } else {
          imageUri = mediaUrl;
        }
      }

      currentStep = "寫入貼文資料";
      const postPayload = {
        content: text,
        deviceId,
        userId,
        likedBy: [],
        savedBy: [],
        commentCount: 0,
        createdAt: serverTimestamp(),
      };

      if (imageUri) {
        postPayload.imageUri = imageUri;
      }
      if (videoUri) {
        postPayload.videoUri = videoUri;
      }

      await addDoc(collection(db, "chat"), postPayload);

      Vibration.vibrate(100);
      earn(10);
      setToastMessage("已發文，獲得 10 枚回音幣");
      setPublishVisible(false);
      setTimeout(() => setToastMessage(null), 2500);
    } catch (error) {
      console.error("發文失敗:", error);
      const rawMessage =
        typeof error?.message === "string" && error.message
          ? error.message
          : "發文失敗，請稍後再試";
      const message = `${currentStep}失敗：${rawMessage}`;
      setToastMessage(message);
      setTimeout(() => setToastMessage(null), 2500);
    } finally {
      setPublishing(false);
    }
  };

  const handleCommentPress = (post) => {
    setSelectedPost(post);
    setCommentVisible(true);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 900);
  };

  const handleCommentAdded = async (postId) => {
    try {
      const postRef = doc(db, "chat", postId);
      await updateDoc(postRef, { commentCount: increment(1) });
    } catch (error) {
      console.error("更新留言數失敗:", error);
    }
  };

  if (!deviceId) {
    return (
      <SafeAreaView style={styles.loadingContainer}>
        <Text style={styles.loadingTitle}>正在連線到廣場...</Text>
        <Text style={styles.loadingSub}>等待裝置識別碼初始化</Text>
        <StatusBar style="auto" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>悠悠廣場</Text>
          <Text style={styles.subtitle}>像社群一樣發貼文、分享照片與影片</Text>
        </View>
        <View style={styles.coinPill}>
          <Ionicons name="diamond" size={16} color="#ffb300" />
          <Text style={styles.coinText}>{money ?? 0}</Text>
        </View>
      </View>

      <FlatList
        data={posts}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
        }
        contentContainerStyle={
          posts.length === 0 ? styles.emptyList : undefined
        }
        renderItem={({ item }) => (
          <FeedPost
            post={item}
            userDeviceId={deviceId}
            userAvatar={
              item.deviceId === deviceId
                ? (myAvatarUrl ?? undefined)
                : undefined
            }
            onCommentPress={handleCommentPress}
            onLikeChange={() => setPosts((current) => [...current])}
          />
        )}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons
              name="chatbubble-ellipses-outline"
              size={52}
              color="#bbb"
            />
            <Text style={styles.emptyTitle}>目前沒有貼文</Text>
            <Text style={styles.emptySub}>按右下角加號，發布第一則內容。</Text>
          </View>
        }
      />

      {toastMessage ? (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </View>
      ) : null}

      <TouchableOpacity
        style={styles.fab}
        onPress={() => setPublishVisible(true)}
        activeOpacity={0.85}
      >
        <Ionicons name="add" size={30} color="#fff" />
      </TouchableOpacity>

      <PublishDialog
        visible={publishVisible}
        onClose={() => setPublishVisible(false)}
        onPublish={handlePublish}
        isLoading={publishing}
        userAvatar={myAvatarUrl ?? undefined}
      />

      <CommentModal
        visible={commentVisible}
        onClose={() => {
          setCommentVisible(false);
          setSelectedPost(null);
        }}
        post={selectedPost}
        userDeviceId={deviceId}
        userAvatar={myAvatarUrl ?? undefined}
        onCommentAdded={handleCommentAdded}
      />

      <StatusBar style="auto" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f6f1ea",
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#eadfd3",
    backgroundColor: "#fffaf5",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  title: {
    fontSize: 24,
    fontWeight: "800",
    color: "#2f2a25",
  },
  subtitle: {
    marginTop: 4,
    fontSize: 12,
    color: "#8a7662",
  },
  coinPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: "#fff3c7",
  },
  coinText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#b57f00",
  },
  emptyList: {
    flexGrow: 1,
  },
  emptyState: {
    flex: 1,
    minHeight: 380,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
  },
  emptyTitle: {
    marginTop: 14,
    fontSize: 18,
    fontWeight: "700",
    color: "#4a4037",
  },
  emptySub: {
    marginTop: 8,
    fontSize: 13,
    color: "#8d7b6f",
    textAlign: "center",
    lineHeight: 18,
  },
  fab: {
    position: "absolute",
    right: 20,
    bottom: 24,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#a29add",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  toast: {
    position: "absolute",
    top: 78,
    alignSelf: "center",
    backgroundColor: "#d87474",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    elevation: 6,
  },
  toastText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "700",
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#fffaf5",
  },
  loadingTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#3a312a",
  },
  loadingSub: {
    marginTop: 8,
    fontSize: 13,
    color: "#8d7b6f",
  },
});
