#include <jni.h>
extern int node_start(int, char**) __asm__("_ZN4node5StartEiPPc");
JNIEXPORT jint JNICALL Java_cn_hi55555_acpremote_MainActivity_runNode(JNIEnv* env, jclass cls, jstring filename, jstring source_apk){
    // node::Start requires a single writable buffer for argv.
    static char data[8192]="node";
    int size=(*env)->GetStringUTFLength(env,filename);
    int apk_size=source_apk ? (*env)->GetStringUTFLength(env,source_apk) : 0;
    if(size>4090)return -1;
    // An unavailable or unexpectedly long source path only disables the delta.
    if(apk_size>4095)apk_size=0;
    char* entry=data+5;
    char* apk=entry+size+1;
    (*env)->GetStringUTFRegion(env,filename,0,(*env)->GetStringLength(env,filename),entry);
    entry[size]=0;
    if(apk_size)(*env)->GetStringUTFRegion(env,source_apk,0,(*env)->GetStringLength(env,source_apk),apk);
    apk[apk_size]=0;
    char* args[]={data,entry,apk,0};
    return node_start(3,args);
}
